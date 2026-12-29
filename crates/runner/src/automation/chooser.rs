//! The tool that answers a page's request for files with the session's uploads, as a person
//! does in the file chooser the session shows.

use std::path::PathBuf;

use anyhow::{Context, bail, ensure};
use async_trait::async_trait;
use browse_core::{Tool, ToolContext, ToolOutput, ToolSpec};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::{
    files::{self, DOWNLOADS, UPLOADS},
    pages::Pages,
    targets::Target,
};

/// The pages' requests for files, and the uploads they are answered with.
pub(super) struct ChooserTool {
    pub pages: Pages,
    pub targets: watch::Receiver<Vec<Target>>,
    pub files: PathBuf,
}

impl ChooserTool {
    pub(super) fn described() -> ToolSpec {
        ToolSpec {
            name: "file_chooser".into(),
            description: "The file choosers pages opened and nobody answered yet, as a \
                click on a page's file input or its upload button opens one: the browser shows \
                no dialog of its own. `list` (the default) gives each open one's `tab` and \
                whether it takes `multiple` files. `answer` gives `tab`'s chooser the session's \
                files named in `files` (`uploads/<name>` or `downloads/<name>` as `files` lists \
                them; a name alone is an upload's), or none, which leaves the page without. The \
                browser reads them from the session's files, so a file of any size is given, \
                where `upload` copies at most 50 MB into the page. A chooser opens a moment \
                after the click that opens it: list again when it is not there yet. A page has \
                one open at a time."
                .into(),
            output_schema: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "answer"] },
                    "tab": {
                        "type": ["integer", "string"],
                        "description": "answer: the tab whose chooser is answered.",
                    },
                    "files": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "answer: the files to give, none to give nothing.",
                    },
                },
            }),
        }
    }

    fn tab_of(&self, target: &str) -> Option<u32> {
        let targets = self.targets.borrow();
        let found = targets.iter().find(|known| known.id == target);
        found.map(|known| known.tab)
    }
}

#[async_trait]
impl Tool for ChooserTool {
    fn spec(&self) -> ToolSpec {
        Self::described()
    }

    async fn call(&self, _ctx: ToolContext, args: Value) -> anyhow::Result<ToolOutput> {
        #[derive(Deserialize)]
        struct Asked {
            action: Option<String>,
            tab: Option<u32>,
            #[serde(default)]
            files: Vec<String>,
        }
        let asked: Asked = serde_json::from_value(args).context("invalid arguments")?;
        ensure!(
            self.pages.uploads(),
            "this session takes no uploads: a page asking for files gets none"
        );
        let open = self.pages.open_requests();
        match asked.action.as_deref().unwrap_or("list") {
            "list" => {
                let listed: Vec<Value> = open
                    .iter()
                    .filter_map(|request| {
                        let tab = self.tab_of(&request.target)?;
                        Some(json!({ "tab": tab, "multiple": request.multiple }))
                    })
                    .collect();
                Ok(ToolOutput::text(json!({ "open": listed }).to_string()))
            }
            "answer" => {
                let tab = asked
                    .tab
                    .context("pass the `tab` whose chooser to answer")?;
                let request = open
                    .iter()
                    .find(|request| self.tab_of(&request.target) == Some(tab))
                    .with_context(|| {
                        format!(
                            "tab {tab} has no file chooser open; click what opens it first, \
                             and `file_chooser` lists those open"
                        )
                    })?;
                ensure!(
                    request.multiple || asked.files.len() <= 1,
                    "tab {tab}'s chooser takes one file"
                );
                let chosen = asked.files.iter().map(|given| {
                    let (directory, name) = match given.split_once('/') {
                        Some((directory, name)) if [UPLOADS, DOWNLOADS].contains(&directory) => {
                            (directory, name)
                        }
                        _ => (UPLOADS, given.as_str()),
                    };
                    files::named(&self.files.join(directory), name)
                        .filter(|path| path.is_file())
                        .with_context(|| {
                            format!("{given} is not among the session's files; `files` lists them")
                        })
                });
                let chosen = chosen.collect::<anyhow::Result<Vec<_>>>()?;
                let answered = self.pages.answer(request.id, chosen).await?;
                ensure!(
                    answered,
                    "tab {tab}'s chooser was answered already, or its page has gone"
                );
                Ok(ToolOutput::text(
                    json!({ "tab": tab, "given": asked.files }).to_string(),
                ))
            }
            other => bail!("unknown action {other}; use list or answer"),
        }
    }
}
