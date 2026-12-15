//! Secrets a page holds come back masked in what the automation returns: a caller reads
//! what a page shows without a token on it ending up in its transcript. A masked value
//! keeps its kind, its length and a digest, so the same value is still recognised and
//! told apart from another, within the session.
//!
//! A value is a secret by its shape, as a token of a known kind is, or by where a snapshot
//! shows it: in a read-only field labelled or shaped as one. `network` masks its exchanges
//! itself, by header and field names. Pictures are left as they are.

use std::sync::LazyLock;

use browse_capture::redaction::looks_like_token_segment;
use browse_core::{Content, ToolOutput, ToolSpec};
use regex::{Captures, Regex};
use serde_json::json;
use sha2::{Digest, Sha256};

/// Tools whose callers may have what they return as it is, with `reveal`.
pub(super) const REVEALS: &[&str] = &["snapshot", "eval", "execute", "console", "webmcp"];

/// What `browse` says of `eval`, which is no longer so.
const AS_IS: &str = "Results are returned as-is, without secret redaction.";

const SAID: &str = " Secrets in what it returns come back masked, as `«redacted xoxp…(79) sha:1a2b3c4d»`: \
    tokens of known kinds (Slack, GitHub, GitLab, OpenAI, Anthropic, Stripe, AWS, Google, npm, \
    Hugging Face), JWTs, bearer and basic credentials and private keys. The sha is the same \
    for the same value throughout the session, to compare values by. `reveal: true` returns \
    them as they are: use it only for a value the task needs to read.";

const SAID_OF_FIELDS: &str = " The value of a read-only field labelled or shaped as a \
    secret (a token, key, password, credential) is masked too.";

/// Tokens of known kinds, and how much of each says its kind and is shown.
static KNOWN: LazyLock<Vec<(Regex, usize)>> = LazyLock::new(|| {
    [
        (r"\bxox[abposr]-[0-9A-Za-z-]{10,}", 4),
        (r"\bxapp-[0-9A-Za-z-]{10,}", 4),
        (r"\bgh[pousr]_[A-Za-z0-9]{36,}", 4),
        (r"\bgithub_pat_[A-Za-z0-9_]{22,}", 11),
        (r"\bglpat-[A-Za-z0-9_-]{20,}", 6),
        (r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}", 3),
        (r"\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}", 8),
        (r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", 4),
        (r"\bAIza[0-9A-Za-z_-]{35}", 4),
        (r"\bnpm_[A-Za-z0-9]{36}\b", 4),
        (r"\bhf_[A-Za-z0-9]{30,}", 3),
        // A JWT's header and claims are both JSON objects, which is what tells one from
        // three dotted words.
        (
            r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
            3,
        ),
        (
            r"-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----",
            10,
        ),
    ]
    .into_iter()
    .map(|(pattern, shown)| (Regex::new(pattern).expect("a valid pattern"), shown))
    .collect()
});

/// A credential after its scheme, which says nothing of its kind.
static SCHEMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(bearer\s+)([A-Za-z0-9._~+/-]{16,}=*)|\b(basic\s+)([A-Za-z0-9+/]{12,}=*)")
        .expect("a valid pattern")
});

/// A read-only field's value in a compact snapshot line, with the field's name where it
/// has one: `- textbox "Token" [ref=e5 readonly value="…"]`.
static READ_ONLY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?m)^([^\n"]*(?:"((?:[^"\\\n]|\\.)*)")?[^\n"]*?\breadonly value=")((?:[^"\\\n]|\\.)*)""#,
    )
    .expect("a valid pattern")
});

/// Labels of fields that hold secrets, as people word them.
static SECRET_LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(?:tokens?|secrets?|password|passphrase|passcode|credentials?|keys?|api[ _-]?keys?|private[ _-]?keys?|bearer|otp)\b",
    )
    .expect("a valid pattern")
});

pub(super) struct Secrets {
    /// What digests are keyed with, so a short secret's digest is no lookup away from it.
    key: [u8; 16],
}

impl Secrets {
    pub(super) fn new() -> Self {
        Self {
            key: uuid::Uuid::new_v4().into_bytes(),
        }
    }

    pub(super) fn masked(&self, tool: &str, mut output: ToolOutput) -> ToolOutput {
        for content in &mut output.content {
            if let Content::Text { text } = content {
                let fields = if tool == "snapshot" {
                    self.mask_fields(text)
                } else {
                    text.clone()
                };
                *text = self.mask_text(&fields);
            }
        }
        output
    }

    fn mask_text(&self, text: &str) -> String {
        let mut text = text.to_owned();
        for (pattern, shown) in KNOWN.iter() {
            if pattern.is_match(&text) {
                text = pattern
                    .replace_all(&text, |found: &Captures| self.mask(&found[0], *shown))
                    .into_owned();
            }
        }
        SCHEMED
            .replace_all(&text, |found: &Captures| {
                let (scheme, credential) = match found.get(1) {
                    Some(scheme) => (scheme.as_str(), &found[2]),
                    None => (&found[3], &found[4]),
                };
                format!("{scheme}{}", self.mask(credential, 0))
            })
            .into_owned()
    }

    fn mask_fields(&self, text: &str) -> String {
        READ_ONLY
            .replace_all(text, |found: &Captures| {
                let value = &found[3];
                let label = found.get(2).map_or("", |label| label.as_str());
                let whole = value.trim_end_matches("...");
                let known = KNOWN.iter().any(|(pattern, _)| pattern.is_match(value));
                let secret = SECRET_LABEL.is_match(label) || looks_like_token_segment(whole);
                // A token of a known kind is masked with its kind by the pass over the text.
                let value = if secret && !known {
                    self.mask(value, 0)
                } else {
                    value.to_owned()
                };
                format!("{}{value}\"", &found[1])
            })
            .into_owned()
    }

    fn mask(&self, value: &str, shown: usize) -> String {
        let digest = Sha256::new()
            .chain_update(self.key)
            .chain_update(value.as_bytes())
            .finalize();
        let sha: String = digest[..4]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let length = value.chars().count();
        let kind: String = value.chars().take(shown).collect();
        if kind.is_empty() {
            format!("«redacted ({length}) sha:{sha}»")
        } else {
            format!("«redacted {kind}…({length}) sha:{sha}»")
        }
    }
}

/// A tool's spec as the session offers it: one that reveals takes `reveal`, and every one
/// says what it masks.
pub(super) fn described(mut spec: ToolSpec) -> ToolSpec {
    if !REVEALS.contains(&spec.name.as_str()) {
        return spec;
    }
    let fields = if spec.name == "snapshot" {
        SAID_OF_FIELDS
    } else {
        ""
    };
    let said = spec.description.replace(AS_IS, "");
    spec.description = format!("{}{SAID}{fields}", said.trim_end());
    if let Some(properties) = spec.input_schema["properties"].as_object_mut() {
        properties.insert(
            "reveal".into(),
            json!({
                "type": "boolean",
                "description": "Return secrets in the result as they are, unmasked (default false).",
            }),
        );
    }
    spec
}
