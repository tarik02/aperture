//! Secrets a page holds come back masked in what the automation returns: a caller reads
//! what a page shows without a token on it ending up in its transcript. A masked value
//! keeps its kind, its length and a digest, so the same value is still recognised and
//! told apart from another within the session, and `download` saves it to a file by that
//! digest.
//!
//! A value is a secret by its shape, as gitleaks' rules know the shapes of tokens, by the
//! scheme it follows (`Bearer …`), or by where a snapshot shows it: in a read-only field
//! labelled or shaped as one. `network` masks its exchanges itself, by header and field
//! names. Pictures are left as they are.

use std::{
    collections::VecDeque,
    sync::{Arc, LazyLock, Mutex, OnceLock},
};

use base64::{Engine, prelude::BASE64_STANDARD};
use browse_capture::redaction::looks_like_token_segment;
use browse_core::{Content, ToolOutput, ToolSpec};
use hmac::{Hmac, KeyInit, Mac};
use regex::{Captures, Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use tracing::debug;

/// Tools that return what a page holds as it is: their spec says that it is masked, and
/// their callers may have it unmasked with `reveal`.
pub(super) const REVEALS: &[&str] = &["snapshot", "eval", "execute", "console", "webmcp"];

/// What `browse` says of `eval`, which is no longer so.
const AS_IS: &str = "Results are returned as-is, without secret redaction.";

const SAID: &str = " Secrets in what it returns come back masked, as \
    `«redacted slack-user-token xoxp…(79) sha:1a2b3c4d»`: tokens of the kinds gitleaks knows \
    (Slack, GitHub, GitLab, OpenAI, Anthropic, Stripe, AWS, Google and some 100 more), JWTs, \
    private keys, and bearer and basic credentials. The sha is the same for the same value \
    throughout the session, to compare values by. To use a secret, `download` it with \
    `sha`: that saves it to a file without returning it. `reveal: true` returns the result \
    unmasked, for a value the task has to read here and now.";

const SAID_BY_NAME: &str = " A value assigned to a secret-sounding name, as in \
    `api_key = …` or `\"token\": \"…\"`, is masked too.";

const SAID_OF_FIELDS: &str = " The value of a read-only field labelled or shaped as a \
    secret (a token, key, password, credential) is masked too.";

/// How many masked values `download` can still save; the one masked longest ago goes first.
const KEPT: usize = 256;

/// gitleaks' rules, as its project has them.
const GITLEAKS: &str = include_str!("gitleaks.toml");

/// The end gitleaks asks of many tokens: a quote, a space or a `;`, as code has after one.
/// Page text ends a token with any other mark too, as a full stop or a bracket.
const CODE_END: &str = r#"(?:[\x60'"\s;]|\\[nr]|$)"#;
const TEXT_END: &str = r"(?:[^0-9A-Za-z_-]|$)";

/// What gitleaks writes between a name and a value in the rules that find a secret by the
/// name it is assigned to (`api_key = …`). Those look only at what `eval` and `console`
/// return, where `.env`-like text turns up: in page text they find nothing the rules by
/// shape do not, and take ten times as long.
const ASSIGNED: &str = r"(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)";

/// What gitleaks' rules by name start with: what may stand before the name.
const BEFORE_NAME: &str = r"[\w.-]{0,50}?";

/// Tools whose results the rules by name look at too.
const BY_NAME: &[&str] = &["eval", "console"];

/// What a rule's pattern may take compiled. gitleaks' rule for any API key takes more than
/// the 10 MB `regex` allows by default.
const PATTERN_SIZE: usize = 64 << 20;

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

static RULES: LazyLock<Rules> = LazyLock::new(Rules::load);

#[derive(Deserialize)]
struct Config {
    #[serde(default)]
    allowlist: AllowlistConfig,
    rules: Vec<RuleConfig>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuleConfig {
    id: String,
    regex: Option<String>,
    secret_group: Option<usize>,
    entropy: Option<f64>,
    #[serde(default)]
    keywords: Vec<String>,
    #[serde(default)]
    allowlists: Vec<AllowlistConfig>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AllowlistConfig {
    condition: Option<String>,
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    regexes: Vec<String>,
    #[serde(default)]
    stopwords: Vec<String>,
    regex_target: Option<String>,
}

struct Rules {
    rules: Vec<Rule>,
    allowed: Vec<Allowed>,
}

struct Rule {
    kind: String,
    source: String,
    pattern: OnceLock<Option<Regex>>,
    group: Option<usize>,
    entropy: Option<f64>,
    /// Lowercase; a text has one of them for the rule to look at it.
    keywords: Vec<String>,
    allowed: Vec<Allowed>,
    /// What else a secret of the rule is, where its pattern says too little.
    holds: Holds,
    /// Whether it finds a secret by the name it is assigned to.
    by_name: bool,
}

impl Rule {
    fn pattern(&self) -> Option<&Regex> {
        self.pattern
            .get_or_init(|| {
                RegexBuilder::new(&self.source)
                    .size_limit(PATTERN_SIZE)
                    .build()
                    .inspect_err(|err| debug!("gitleaks' rule {} is left out: {err}", self.kind))
                    .ok()
            })
            .as_ref()
    }
}

type Holds = fn(&str) -> bool;

/// What a rule's find is let be by.
struct Allowed {
    target: Target,
    regexes: Vec<Regex>,
    stopwords: Vec<String>,
}

enum Target {
    Secret,
    Match,
    Line,
}

impl Allowed {
    /// None for one that never holds here: one that asks for a file's path, of which a
    /// tool's result has none.
    fn of(config: &AllowlistConfig) -> Option<Self> {
        let by_path = !config.paths.is_empty();
        if by_path && (config.condition.as_deref() == Some("AND") || config.regexes.is_empty()) {
            return None;
        }
        let target = match config.regex_target.as_deref() {
            Some("match") => Target::Match,
            Some("line") => Target::Line,
            _ => Target::Secret,
        };
        Some(Self {
            target,
            regexes: config
                .regexes
                .iter()
                .filter_map(|regex| Regex::new(regex).ok())
                .collect(),
            stopwords: config
                .stopwords
                .iter()
                .map(|word| word.to_lowercase())
                .collect(),
        })
    }

    fn lets_be(&self, text: &str, whole: (usize, usize), secret: &str) -> bool {
        let target = match self.target {
            Target::Secret => secret,
            Target::Match => &text[whole.0..whole.1],
            Target::Line => {
                let start = text[..whole.0].rfind('\n').map_or(0, |at| at + 1);
                let end = text[whole.1..]
                    .find('\n')
                    .map_or(text.len(), |at| whole.1 + at);
                &text[start..end]
            }
        };
        if self.regexes.iter().any(|regex| regex.is_match(target)) {
            return true;
        }
        let secret = secret.to_lowercase();
        self.stopwords.iter().any(|word| secret.contains(word))
    }
}

impl Rules {
    fn load() -> Self {
        let config: Config = toml::from_str(GITLEAKS).expect("gitleaks' rules are TOML");
        let mut rules: Vec<Rule> = config
            .rules
            .into_iter()
            .filter_map(|rule| {
                let regex = rule.regex?;
                let by_name = regex.contains(ASSIGNED);
                // What comes before the name is not masked, and a pattern that starts with
                // it is scanned ten times as slowly as one that starts with the name.
                let regex = match by_name {
                    true => regex.replacen(BEFORE_NAME, "", 1),
                    false => regex,
                };
                Some(Rule {
                    kind: rule.id,
                    source: regex.replace(CODE_END, TEXT_END),
                    pattern: OnceLock::new(),
                    group: rule.secret_group,
                    entropy: rule.entropy,
                    keywords: rule
                        .keywords
                        .iter()
                        .map(|word| word.to_lowercase())
                        .collect(),
                    allowed: rule.allowlists.iter().filter_map(Allowed::of).collect(),
                    // A name such as `key` is given words and labels too, in any language;
                    // a credential has a digit.
                    holds: match by_name {
                        true => |value| value.bytes().any(|byte| byte.is_ascii_digit()),
                        false => |_| true,
                    },
                    by_name,
                })
            })
            .collect();
        // gitleaks finds credentials in code, which names them; in what a page shows, an
        // authorization's scheme says what follows it.
        let schemes: [(&str, &str, Holds); 2] = [
            // A placeholder, as `Bearer YOUR_TOKEN`, has no digit.
            (
                "bearer",
                r"(?i)\bbearer\s+([A-Za-z0-9._~+/-]{16,}=*)",
                |token| token.bytes().any(|byte| byte.is_ascii_digit()),
            ),
            // Prose has `basic` before words too: a credential is a user and a password.
            (
                "basic",
                r"(?i)\bbasic\s+([A-Za-z0-9+/]{12,}={0,2})",
                |credential| {
                    BASE64_STANDARD
                        .decode(credential)
                        .is_ok_and(|decoded| decoded.contains(&b':'))
                },
            ),
        ];
        for (kind, pattern, holds) in schemes {
            rules.push(Rule {
                kind: kind.into(),
                source: pattern.into(),
                pattern: OnceLock::new(),
                group: Some(1),
                entropy: Some(3.0),
                keywords: vec![kind.into()],
                allowed: Vec::new(),
                holds,
                by_name: false,
            });
        }
        // A secret both kinds of rule find is told by its shape.
        rules.sort_by_key(|rule| rule.by_name);
        Self {
            rules,
            allowed: Allowed::of(&config.allowlist).into_iter().collect(),
        }
    }

    /// Where secrets are in `text`, none overlapping another: by the rules by name too
    /// where `by_name`.
    fn found(&self, text: &str, by_name: bool) -> Vec<Found<'_>> {
        let lower = text.to_lowercase();
        let mut found = Vec::new();
        for rule in self.rules.iter().filter(|rule| by_name || !rule.by_name) {
            if !rule.keywords.is_empty() && !rule.keywords.iter().any(|word| lower.contains(word)) {
                continue;
            }
            // Compiling every Unicode pattern up front costs hundreds of MiB per runner.
            let Some(pattern) = rule.pattern() else {
                continue;
            };
            for captures in pattern.captures_iter(text) {
                let whole = captures.get(0).expect("a match");
                let secret = secret_of(rule, &captures);
                let (start, end) = (secret.start(), secret.end());
                if start == end
                    || !(rule.holds)(secret.as_str())
                    || rule
                        .entropy
                        .is_some_and(|least| entropy(secret.as_str()) < least)
                {
                    continue;
                }
                let span = (whole.start(), whole.end());
                let allowed = self.allowed.iter().chain(&rule.allowed);
                if allowed
                    .into_iter()
                    .any(|allowed| allowed.lets_be(text, span, secret.as_str()))
                {
                    continue;
                }
                found.push(Found { start, end, rule });
            }
        }
        found.sort_by_key(|found| (found.start, std::cmp::Reverse(found.end)));
        let mut kept: Vec<Found> = Vec::with_capacity(found.len());
        for found in found {
            if kept.last().is_none_or(|last| found.start >= last.end) {
                kept.push(found);
            }
        }
        kept
    }
}

struct Found<'a> {
    start: usize,
    end: usize,
    rule: &'a Rule,
}

/// The rule's secret group, else its first group that matched, else all it matched.
fn secret_of<'t>(rule: &Rule, captures: &Captures<'t>) -> regex::Match<'t> {
    if let Some(found) = rule.group.and_then(|group| captures.get(group)) {
        return found;
    }
    (1..captures.len())
        .filter_map(|group| captures.get(group))
        .find(|found| !found.is_empty())
        .unwrap_or_else(|| captures.get(0).expect("a match"))
}

fn entropy(text: &str) -> f64 {
    let mut counts = std::collections::HashMap::new();
    for char in text.chars() {
        *counts.entry(char).or_insert(0usize) += 1;
    }
    let length = text.chars().count() as f64;
    counts
        .values()
        .map(|&count| {
            let share = count as f64 / length;
            -share * share.log2()
        })
        .sum()
}

/// Parses the rules ahead of the first call.
pub(super) fn warm() {
    std::thread::spawn(|| LazyLock::force(&RULES));
}

/// The session's masking, and the values it masked, for `download` to save.
#[derive(Clone)]
pub(super) struct Redaction {
    /// What digests are keyed with, so a short secret's digest is no lookup away from it.
    key: [u8; 16],
    masked: Arc<Mutex<VecDeque<(String, String)>>>,
}

impl Redaction {
    pub(super) fn new() -> Self {
        Self {
            key: uuid::Uuid::new_v4().into_bytes(),
            masked: Arc::default(),
        }
    }

    /// The value masked with `sha`, of the last ones masked. `sha:` before it is taken too.
    pub(super) fn value_of(&self, sha: &str) -> Option<String> {
        let sha = sha.trim().trim_start_matches("sha:").to_ascii_lowercase();
        let masked = self.masked.lock().expect("not poisoned");
        let mut named = masked.iter().filter(|(known, _)| *known == sha);
        let (_, value) = named.next()?;
        // Two values of one digest are told apart by neither.
        named.next().is_none().then(|| value.clone())
    }

    pub(super) fn masked(&self, tool: &str, mut output: ToolOutput) -> ToolOutput {
        for content in &mut output.content {
            if let Content::Text { text } = content {
                let fields = if tool == "snapshot" {
                    self.mask_fields(text)
                } else {
                    text.clone()
                };
                *text = self.mask_text(&fields, BY_NAME.contains(&tool));
            }
        }
        output
    }

    fn mask_text(&self, text: &str, by_name: bool) -> String {
        let found = RULES.found(text, by_name);
        if found.is_empty() {
            return text.to_owned();
        }
        let mut masked = String::with_capacity(text.len());
        let mut at = 0;
        for found in found {
            masked.push_str(&text[at..found.start]);
            let secret = &text[found.start..found.end];
            let shown = found
                .rule
                .keywords
                .iter()
                .filter(|word| word.len() <= 12 && secret.to_lowercase().starts_with(*word))
                .map(|word| word.len())
                .max()
                .unwrap_or(0);
            masked.push_str(&self.mask(secret, &found.rule.kind, shown));
            at = found.end;
        }
        masked.push_str(&text[at..]);
        masked
    }

    fn mask_fields(&self, text: &str) -> String {
        READ_ONLY
            .replace_all(text, |found: &Captures| {
                let value = &found[3];
                let label = found.get(2).map_or("", |label| label.as_str());
                let whole = value.trim_end_matches("...");
                let secret = SECRET_LABEL.is_match(label) || looks_like_token_segment(whole);
                // A token of a kind the rules know is masked with its kind by the pass
                // over the text.
                let value = if secret && RULES.found(value, false).is_empty() {
                    self.mask(value, "field", 0)
                } else {
                    value.to_owned()
                };
                format!("{}{value}\"", &found[1])
            })
            .into_owned()
    }

    /// The masked form of `secret`, as it is found in a result: as JSON, or a snapshot,
    /// escapes it. What is kept and digested is the value itself, the same wherever it is
    /// found.
    fn mask(&self, secret: &str, kind: &str, shown: usize) -> String {
        let value = match secret.contains('\\') {
            true => serde_json::from_str::<String>(&format!("\"{secret}\""))
                .unwrap_or_else(|_| secret.to_owned()),
            false => secret.to_owned(),
        };
        let sha = self.sha(&value);
        let length = value.chars().count();
        let prefix: String = value.chars().take(shown).collect();
        self.keep(&sha, value);
        if prefix.is_empty() {
            format!("«redacted {kind} ({length}) sha:{sha}»")
        } else {
            format!("«redacted {kind} {prefix}…({length}) sha:{sha}»")
        }
    }

    /// The first 8 hex digits of the value's HMAC-SHA256 with the session's key: what a
    /// mask shows, and what `download` answers with, so the two are matched.
    pub(super) fn sha(&self, value: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.key).expect("HMAC takes any key");
        mac.update(value.as_bytes());
        let digest = mac.finalize().into_bytes();
        digest[..4]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn keep(&self, sha: &str, value: String) {
        let mut masked = self.masked.lock().expect("not poisoned");
        masked.retain(|(known, kept)| !(known == sha && *kept == value));
        if masked.len() == KEPT {
            masked.pop_front();
        }
        masked.push_back((sha.to_owned(), value));
    }
}

/// A tool's spec as the session offers it, saying what it masks.
pub(super) fn described(mut spec: ToolSpec) -> ToolSpec {
    spec.output_schema = None;
    if !REVEALS.contains(&spec.name.as_str()) {
        return spec;
    }
    let fields = if spec.name == "snapshot" {
        SAID_OF_FIELDS
    } else {
        ""
    };
    let by_name = if BY_NAME.contains(&spec.name.as_str()) {
        SAID_BY_NAME
    } else {
        ""
    };
    let said = spec.description.replace(AS_IS, "");
    spec.description = format!("{}{SAID}{fields}{by_name}", said.trim_end());
    if let Some(properties) = spec.input_schema["properties"].as_object_mut() {
        properties.insert(
            "reveal".into(),
            json!({
                "type": "boolean",
                "description": "Return the result unmasked (default false). Prefer `download` with the mask's `sha`, which keeps the value out of the transcript.",
            }),
        );
    }
    spec
}
