use std::collections::HashMap;

use browse_core::{
    DocumentId, Frame, FrameId, LoadState, NavigationId, PageEvent, Realm, World, order_frames,
};
use serde_json::Value;

use super::{Events, Load};

struct Document {
    frame: Frame,
    loader: String,
}

pub(super) struct Execution {
    pub id: u64,
    pub params: Value,
}

#[derive(Default)]
pub(super) struct Tree {
    pub target: String,
    top: Option<FrameId>,
    navigating: bool,
    frames: HashMap<FrameId, Document>,
    pub contexts: HashMap<Realm, Execution>,
    pub has_document: bool,
    pub owners: HashMap<u64, FrameId>,
}

impl Tree {
    pub fn ready(&self) -> bool {
        !self.target.is_empty() && self.main().is_some()
    }

    pub fn main(&self) -> Option<&Frame> {
        self.frame(self.top.as_ref()?)
    }

    pub fn frame(&self, id: &FrameId) -> Option<&Frame> {
        Some(&self.frames.get(id)?.frame)
    }

    pub fn snapshot(&self) -> Vec<Frame> {
        let Some(main) = self.main() else {
            return Vec::new();
        };
        order_frames(
            &self.frames,
            main.id.clone(),
            |d| d.frame.parent.as_ref(),
            |d| d.frame.clone(),
        )
    }

    pub fn probe(&self) -> Option<(DocumentId, u64)> {
        let main = self.main()?;
        let realm = Realm {
            frame: main.id.clone(),
            world: World::Isolated,
        };
        Some((main.document, self.contexts.get(&realm)?.id))
    }

    pub fn loading(&mut self, load: Load, url: &str, events: &Events) {
        let Some(main) = self.main() else { return };
        if load == Load::Started {
            events.page(PageEvent::NavigationStarted {
                frame: main.id.clone(),
                navigation: None,
                url: url.to_owned(),
            });
            self.navigating = true;
        } else if matches!(load, Load::Aborted | Load::Failed) && self.navigating {
            events.page(PageEvent::NavigationAborted {
                frame: main.id.clone(),
            });
            self.navigating = false;
        }
    }

    pub fn loaded(&self, document: DocumentId, state: LoadState, events: &Events) {
        if let Some(frame) = self.main().filter(|frame| frame.document == document) {
            events.page(PageEvent::Loaded {
                frame: frame.id.clone(),
                document,
                state,
            });
        }
    }

    pub fn reset(&mut self, events: &Events) {
        if let Some(old) = self.top.take() {
            events.page(PageEvent::FrameDetached(old));
        }
        *self = Self::default();
    }

    fn remove(&mut self, id: &FrameId) {
        let mut removed = vec![id.clone()];
        while let Some(frame) = removed.pop() {
            self.contexts.retain(|realm, _| realm.frame != frame);
            self.owners.retain(|_, child| *child != frame);
            self.frames.remove(&frame);
            for doc in self.frames.values() {
                if doc.frame.parent.as_ref() == Some(&frame) {
                    removed.push(doc.frame.id.clone());
                }
            }
        }
    }

    fn update(&mut self, info: &Value, events: &Events) {
        let (Some(id), Some(loader)) = (info["id"].as_str(), info["loaderId"].as_str()) else {
            return;
        };
        let id = FrameId::from(id);
        let parent = info["parentId"].as_str().map(FrameId::from);
        let url = info["url"].as_str().unwrap_or_default().to_owned();
        let attached = !self.frames.contains_key(&id);
        if let Some(current) = self.frames.get_mut(&id) {
            if current.loader == loader {
                if current.frame.url != url {
                    current.frame.url.clone_from(&url);
                    events.page(PageEvent::UrlChanged { frame: id, url });
                }
                return;
            }
            self.remove(&id);
        }
        if parent.is_none() {
            self.top = Some(id.clone());
            self.navigating = false;
        }
        let document = DocumentId::next();
        let name = info["name"].as_str().unwrap_or_default().to_owned();
        let frame = Frame {
            id: id.clone(),
            parent,
            url: url.clone(),
            name: name.clone(),
            document,
        };
        if attached {
            events.page(PageEvent::FrameAttached(frame.clone()));
        }
        self.frames.insert(
            id.clone(),
            Document {
                frame,
                loader: loader.to_owned(),
            },
        );
        events.page(PageEvent::Committed {
            frame: id,
            document,
            navigation: Some(NavigationId::from(document.0.to_string())),
            url,
            name,
        });
    }

    pub fn refresh(&mut self, target: &str, root: &Value, events: &Events) {
        self.target = target.to_owned();
        let mut pending = vec![root];
        while let Some(node) = pending.pop() {
            self.update(&node["frame"], events);
            if let Some(children) = node["childFrames"].as_array() {
                pending.extend(children);
            }
        }
    }

    pub fn document(&mut self, root: &Value) {
        self.has_document = true;
        self.owners.clear();
        self.nodes(root);
    }

    pub fn nodes(&mut self, node: &Value) {
        if let (Some(id), Some(child)) = (
            node["nodeId"].as_u64(),
            node["contentDocument"]["frameId"].as_str(),
        ) {
            self.owners.insert(id, FrameId::from(child));
            self.nodes(&node["contentDocument"]);
        }
        for field in ["children", "shadowRoots"] {
            if let Some(nodes) = node[field].as_array() {
                for item in nodes {
                    self.nodes(item);
                }
            }
        }
    }

    pub fn event(&mut self, method: &str, params: &Value, events: &Events) {
        match method {
            "Runtime.executionContextCreated" => {
                let c = &params["context"];
                let world = match c["type"].as_str() {
                    Some("user") if c["name"] == "aperture" => World::Isolated,
                    Some("normal") => World::Main,
                    _ => return,
                };
                if let (Some(frame), Some(id)) = (c["frameId"].as_str(), c["id"].as_u64()) {
                    let realm = Realm {
                        frame: frame.into(),
                        world,
                    };
                    self.contexts.insert(
                        realm,
                        Execution {
                            id,
                            params: params.clone(),
                        },
                    );
                }
            }
            "Page.frameNavigated" => self.update(&params["frame"], events),
            "Page.frameDetached" => {
                if let Some(frame) = params["frameId"].as_str().map(FrameId::from) {
                    self.remove(&frame);
                    events.page(PageEvent::FrameDetached(frame));
                }
            }
            "Page.loadEventFired" | "Page.domContentEventFired" => {
                if let Some(frame) = self.main() {
                    let state = if method == "Page.loadEventFired" {
                        LoadState::Load
                    } else {
                        LoadState::DomContentLoaded
                    };
                    self.loaded(frame.document, state, events);
                }
            }
            "DOM.documentUpdated" => {
                self.has_document = false;
                self.owners.clear();
            }
            "DOM.setChildNodes" => {
                if let Some(nodes) = params["nodes"].as_array() {
                    for node in nodes {
                        self.nodes(node);
                    }
                }
            }
            "DOM.childNodeInserted" => self.nodes(&params["node"]),
            "DOM.childNodeRemoved" => {
                if let Some(id) = params["nodeId"].as_u64() {
                    self.owners.remove(&id);
                }
            }
            _ => {}
        }
    }
}
