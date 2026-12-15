//! Values that move between a page and the session's files without being told: `download`
//! saves what a page holds among the downloads, and `fill` and `eval` take what a file of
//! the session holds. A value that moved so is left out of every result that follows, as
//! one that a snapshot of the page would show.

use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use anyhow::{Context, bail, ensure};
use async_trait::async_trait;
use browse_core::{Content, Tool, ToolContext, ToolOutput, ToolSpec};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::{
    beneath::Beneath,
    files::{self, DOWNLOADS, Downloads, Kept, UPLOADS},
};

use super::redaction::Redaction;

/// How short a value may be and still be left out of results other than the one of the
/// call that moved it: a short one is found in ordinary text too.
const MASKED_FROM: usize = 8;
/// How many values are left out at once; the oldest goes first.
const KEPT: usize = 100;
/// The most a file given to a page holds.
const READ_AT_MOST: u64 = 1 << 20;
/// What a value is given from a page by default: a field's value, else its text.
const VALUE_OF_ELEMENT: &str =
    "(element) => typeof element.value === \"string\" ? element.value : element.textContent";

/// The values that moved, each with the file it moved through.
#[derive(Clone, Default)]
pub(super) struct Secrets(Arc<Mutex<Vec<(String, String)>>>);

impl Secrets {
    fn keep(&self, value: &str, file: &str) {
        if value.chars().count() < MASKED_FROM {
            return;
        }
        let mut kept = self.0.lock().expect("not poisoned");
        kept.retain(|(known, _)| known != value);
        if kept.len() == KEPT {
            kept.remove(0);
        }
        kept.push((value.to_owned(), file.to_owned()));
    }

    /// Leaves the values that moved out of what a tool answered.
    pub(super) fn mask(&self, output: &mut ToolOutput) {
        let kept = self.0.lock().expect("not poisoned");
        for (value, file) in kept.iter() {
            mask(output, value, file);
        }
    }
}

/// Puts the file's name where `value` is in what a tool answered, as it is and as JSON has it.
fn mask(output: &mut ToolOutput, value: &str, file: &str) {
    if value.is_empty() {
        return;
    }
    let escaped = serde_json::to_string(value).expect("a string is JSON");
    let escaped = &escaped[1..escaped.len() - 1];
    let instead = format!("[secret {file}]");
    for content in &mut output.content {
        if let Content::Text { text } = content {
            if text.contains(value) {
                *text = text.replace(value, &instead);
            }
            if escaped != value && text.contains(escaped) {
                *text = text.replace(escaped, &instead);
            }
        }
    }
}

/// The text of a file of the session's, named as `files` lists it: `uploads/<name>` or
/// `downloads/<name>`, or a name alone for an upload's. Gives the path as it was named.
fn read(files: &Path, given: &str) -> anyhow::Result<(String, String)> {
    let (directory, name) = match given.split_once('/') {
        Some((directory, name)) if [UPLOADS, DOWNLOADS].contains(&directory) => (directory, name),
        _ => (UPLOADS, given),
    };
    let not_there = || format!("{given} is not among the session's files; `files` lists them");
    files::named(&files.join(directory), name).with_context(not_there)?;
    let path = format!("{directory}/{name}");
    let file = Beneath::open(files)
        .and_then(|files| files.file(Path::new(&path)))
        .with_context(not_there)?;
    let mut bytes = Vec::new();
    file.take(READ_AT_MOST + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= READ_AT_MOST,
        "{path} is larger than the 1 MB a value is taken from"
    );
    let text = String::from_utf8(bytes).with_context(|| format!("{path} holds no UTF-8 text"))?;
    Ok((path, text))
}

/// `download`: what `eval` gives, saved among the session's downloads in place of being
/// answered.
pub(super) struct DownloadTool {
    pub eval: Arc<dyn Tool>,
    pub downloads: Downloads,
    pub secrets: Secrets,
    pub redaction: Redaction,
}

impl DownloadTool {
    /// `eval`'s arguments, the name of the file, and the `sha` of a masked value.
    pub(super) fn described(eval: &ToolSpec) -> ToolSpec {
        let mut schema = eval.input_schema.clone();
        schema["properties"]["name"] = json!({
            "type": "string",
            "description": "The file's name among the downloads, as `token.txt`: a file of that name is replaced.",
        });
        schema["properties"]["expression"]["description"] = json!(
            "As for eval. Left out with ref/selector, the element's value is saved, or its text where it has none."
        );
        schema["properties"]["sha"] = json!({
            "type": "string",
            "description": "In place of tab and ref/selector/expression: the sha of a value a result showed masked, as `1a2b3c4d` of `«redacted … sha:1a2b3c4d»`. The value is saved as it was before it was masked.",
        });
        schema["required"] = json!(["name"]);
        ToolSpec {
            name: "download".into(),
            description: "Save a value of the page into the session's files as \
                `downloads/<name>` without returning it: a token, a key, a password, or \
                whatever else should not be read in the transcript. It is evaluated as `eval` \
                does: give ref/selector for a field's value or an element's text, or an \
                expression for a value the page computes, such as what an in-page `fetch` \
                answers. A string is saved as it is, anything else as JSON. Returns only the \
                file's `path`, its `size` in bytes and the first 8 hex digits of its SHA-256; \
                fetch the file as any other of the session's (`sessions.file_link`, or \
                `/files/<path>`) and delete it with `files` once you have it. The value is \
                left out of every result that follows in the session, a snapshot's too, as \
                long as it is 8 characters or more. Up to 100 000 characters. With \
                `sha`, saves a secret a result showed masked, as it was, in place of evaluating \
                anything: of the last 256 secrets masked in the session."
                .into(),
            input_schema: schema,
        }
    }
}

impl DownloadTool {
    /// What `eval` gives for the arguments, or what it failed with.
    async fn evaluated(
        &self,
        ctx: ToolContext,
        mut args: Value,
    ) -> anyhow::Result<Result<String, ToolOutput>> {
        let asked = args.as_object_mut().context("invalid arguments")?;
        if !asked.contains_key("expression") {
            ensure!(
                asked.contains_key("ref") || asked.contains_key("selector"),
                "pass ref/selector for an element's value, an expression, or a sha"
            );
            asked.insert("expression".into(), json!(VALUE_OF_ELEMENT));
        }
        let output = self.eval.call(ctx, args).await?;
        if output.is_error {
            return Ok(Err(output));
        }
        // What eval answers is the value as JSON, or something else that tells no value.
        let answered = match output.content.first() {
            Some(Content::Text { text }) => serde_json::from_str::<Value>(text).ok(),
            _ => None,
        };
        let value = match answered {
            Some(Value::String(value)) => value,
            Some(Value::Null) => bail!("the page gave nothing to save"),
            Some(Value::Object(said)) if said.get("result") == Some(&Value::Null) => {
                let hint = said.get("hint").and_then(Value::as_str);
                bail!(
                    "the page gave nothing to save. {}",
                    hint.unwrap_or_default()
                )
            }
            Some(value) => value.to_string(),
            None => bail!("the value is longer than the 100 000 characters eval gives"),
        };
        Ok(Ok(value))
    }
}
#[async_trait]
impl Tool for DownloadTool {
    fn spec(&self) -> ToolSpec {
        Self::described(&self.eval.spec())
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let asked = args.as_object_mut().context("invalid arguments")?;
        let name = match asked.remove("name") {
            Some(Value::String(name)) => name,
            _ => bail!("pass the file's `name`"),
        };
        ensure!(
            self.downloads.allowed(),
            "this session has no downloads: nothing could fetch the file"
        );
        let value = match asked.remove("sha") {
            Some(sha) => {
                let sha = sha
                    .as_str()
                    .context("sha is the digest a masked value shows")?;
                let evaluated = ["tab", "ref", "selector", "expression"];
                ensure!(
                    !evaluated.iter().any(|key| asked.contains_key(*key)),
                    "pass sha, or what to evaluate in a tab, not both"
                );
                self.redaction.value_of(sha).with_context(|| {
                    format!(
                        "no secret masked lately has the sha {sha}: mask it again by reading it"
                    )
                })?
            }
            None => match self.evaluated(ctx, args).await? {
                Ok(value) => value,
                Err(output) => return Ok(output),
            },
        };
        let path = format!("{DOWNLOADS}/{name}");
        match self.downloads.save(&name, value.as_bytes()) {
            Ok(()) => {}
            Err(Kept::Failed(err)) => return Err(err.into()),
            Err(kept) => bail!("{kept}"),
        }
        self.secrets.keep(&value, &path);
        let digest = Sha256::digest(value.as_bytes());
        let prefix: String = digest[..4]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(ToolOutput::text(
            json!({ "path": path, "size": value.len(), "sha256_prefix": prefix }).to_string(),
        ))
    }
}

/// `fill` and `eval`, which take a value from a file of the session's: `fill` a field's
/// `value_file`, `eval` its `arg_file`. The value is not in what they answer.
pub(super) struct FromFile {
    pub tool: Arc<dyn Tool>,
    pub files: PathBuf,
    pub secrets: Secrets,
}

const FILE_NAMED: &str =
    "`uploads/<name>` or `downloads/<name>` as `files` lists it; a name alone is an upload's";

impl FromFile {
    pub(super) fn described(mut spec: ToolSpec) -> ToolSpec {
        let properties = &mut spec.input_schema["properties"];
        match spec.name.as_str() {
            "fill" => {
                let value_file = json!({
                    "type": "string",
                    "description": format!("In place of value: the text of a file of the session's, {FILE_NAMED}. The result says how long it is, not what it is."),
                });
                properties["value_file"] = value_file.clone();
                properties["fields"]["items"]["properties"]["value_file"] = value_file;
                spec.description.push_str(
                    " A password or key is filled from a file of the session's with value_file, \
                    and is then left out of every result that follows in the session.",
                );
            }
            "eval" => {
                properties["arg_file"] = json!({
                    "type": "string",
                    "description": format!("In place of arg: the text of a file of the session's, {FILE_NAMED}, passed as a string."),
                });
                spec.description.push_str(
                    " arg_file passes a file of the session's as arg, as for a key the page is \
                    to use: it is then left out of every result that follows in the session.",
                );
            }
            _ => {}
        }
        spec
    }

    /// Puts the text of the file `field` names in its value. Gives the file and its text.
    fn take(
        &self,
        field: &mut Map<String, Value>,
        file: &str,
        value: &str,
    ) -> anyhow::Result<Option<(String, String)>> {
        let Some(given) = field.remove(file) else {
            return Ok(None);
        };
        let given = given
            .as_str()
            .with_context(|| format!("{file} names a file"))?;
        ensure!(
            !field.contains_key(value),
            "pass {value} or {file}, not both"
        );
        let (path, text) = read(&self.files, given)?;
        field.insert(value.to_owned(), json!(text));
        Ok(Some((path, text)))
    }
}

#[async_trait]
impl Tool for FromFile {
    fn spec(&self) -> ToolSpec {
        Self::described(self.tool.spec())
    }

    async fn call(&self, ctx: ToolContext, mut args: Value) -> anyhow::Result<ToolOutput> {
        let name = self.tool.spec().name;
        let asked = args.as_object_mut().context("invalid arguments")?;
        // Each file given, by the field it fills where there are several.
        let mut given: Vec<(Option<usize>, String, String)> = Vec::new();
        if name == "eval" {
            if let Some((path, text)) = self.take(asked, "arg_file", "arg")? {
                given.push((None, path, text));
            }
        } else if let Some(Value::Array(fields)) = asked.get_mut("fields") {
            for (index, field) in fields.iter_mut().enumerate() {
                let Some(field) = field.as_object_mut() else {
                    continue;
                };
                if let Some((path, text)) = self.take(field, "value_file", "value")? {
                    given.push((Some(index), path, text));
                }
            }
        } else if let Some((path, text)) = self.take(asked, "value_file", "value")? {
            given.push((Some(0), path, text));
        }
        // Before the call, so that what it fails with is masked as well.
        for (_, path, text) in &given {
            self.secrets.keep(text, path);
        }
        let mut output = self.tool.call(ctx, args).await?;
        // `fill` tells the start of what it typed: of a file's text, it tells how long it is.
        if name == "fill"
            && let Some(Content::Text { text }) = output.content.first_mut()
            && let Ok(mut said) = serde_json::from_str::<Value>(text)
            && let Some(filled) = said.get_mut("filled").and_then(Value::as_array_mut)
        {
            for (index, path, value) in &given {
                if let Some(field) = index.and_then(|index| filled.get_mut(index))
                    && field.get("value").is_some()
                {
                    field["value"] =
                        json!(format!("[{path}: {} characters]", value.chars().count()));
                }
            }
            *text = serde_json::to_string_pretty(&said)?;
        }
        for (_, path, text) in &given {
            mask(&mut output, text, path);
        }
        Ok(output)
    }
}
