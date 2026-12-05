//! ```` ```mermaid ```` fences drawn as their diagrams (GitHub's and WebStorm's previews do).
//!
//! DECISION: mermaid.js itself (MIT, [`VERSION`], `assets/mermaid/`, embedded in the binary: no
//! network, the installed app has it) in one offscreen WKWebView ([`webkit`]), not a Rust port:
//! every diagram type mermaid has, drawn as GitHub draws it. The page renders a fence to SVG
//! (labels as SVG text, `htmlLabels: false`) themed by the preview's tokens ([`theme`]), then
//! draws that SVG into a canvas at [`SCALE`]: a PNG exactly as WebKit draws it (an SVG it can't
//! rasterize, a tainted canvas, comes back as the SVG, which GPUI draws with resvg).
//!
//! - Cached by source + theme + mermaid's version in the preview's image cache
//!   (`md-images/mermaid-<key>.png`): the parse finds a cached one off the UI thread, so its row
//!   is laid out at the diagram's size from the first frame (no jumps).
//! - Rendered once per source; until then (and when it fails) the fence shows as code, mermaid's
//!   error under it. A fence being edited keeps its last diagram until the new one is in.
//! - The renderer is a seam ([`Renderer`]): WebKit in the app, a test's own through
//!   [`DiagramRenderer`].

#[cfg(target_os = "macos")]
mod webkit;

use std::cell::RefCell;
use std::collections::HashMap;
use std::hash::{Hash as _, Hasher as _};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use futures::channel::oneshot;
use gpui_kit::{App, Global, Rgba};

use super::doc::{Node, Row, RowKind};
use super::image;
use super::style;
use crate::look;

/// The mermaid.js in `assets/mermaid/` (a cache key: a new one draws every diagram again).
pub const VERSION: &str = "12.4.1";
/// A diagram's PNG has this many pixels per point (Retina).
pub const SCALE: f32 = 2.0;

/// A rendered diagram's file and its size in points.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub path: PathBuf,
    pub size: (f32, f32),
}

/// Where a fence's diagram is.
#[derive(Clone, Debug, PartialEq)]
pub enum Drawing {
    /// Being rendered: the fence's last diagram stands in (it's being edited), else its code.
    Pending {
        previous: Option<Picture>,
    },
    Done(Picture),
    /// Mermaid's error: the code shows, the error under it.
    Failed(String),
}

impl Drawing {
    /// The picture drawn for it, if any.
    pub fn picture(&self) -> Option<&Picture> {
        match self {
            Drawing::Done(p) | Drawing::Pending { previous: Some(p) } => Some(p),
            _ => None,
        }
    }
}

/// Every fence's drawing, by its source.
pub type Diagrams = HashMap<String, Drawing>;

/// What a renderer hands back: the SVG, its PNG at [`SCALE`] (base64; none when WebKit could
/// not rasterize it) and its natural size in points.
#[derive(Clone, Debug, PartialEq)]
pub struct Rendered {
    pub svg: String,
    pub png: Option<String>,
    pub size: (f32, f32),
}

/// A render's answer: the diagram, or mermaid's error.
pub type Answer = oneshot::Receiver<Result<Rendered, String>>;

/// What renders a fence (on the main thread; the answer comes later).
pub trait Renderer {
    fn render(&self, source: &str, theme: &str) -> Answer;
}

/// The renderer the preview uses: WebKit, unless a test set its own.
#[derive(Clone)]
pub struct DiagramRenderer(pub Rc<dyn Renderer>);

impl Global for DiagramRenderer {}

pub fn renderer(cx: &App) -> Rc<dyn Renderer> {
    match cx.try_global::<DiagramRenderer>() {
        Some(r) => r.0.clone(),
        None => Rc::new(WebKit),
    }
}

/// mermaid.js in an offscreen WKWebView.
pub struct WebKit;

impl Renderer for WebKit {
    #[cfg(target_os = "macos")]
    fn render(&self, source: &str, theme: &str) -> Answer {
        webkit::render(source, theme)
    }

    #[cfg(not(target_os = "macos"))]
    fn render(&self, _: &str, _: &str) -> Answer {
        let (tx, rx) = oneshot::channel();
        let _ = tx.send(Err("diagrams are drawn by WebKit (macOS)".into()));
        rx
    }
}

/// A render asked of a [`FakeRenderer`]: its source, theme and answer (until given).
type Asked = (
    String,
    String,
    Option<oneshot::Sender<Result<Rendered, String>>>,
);

/// A renderer that answers when a test says (tests).
#[derive(Clone, Default)]
pub struct FakeRenderer {
    asked: Rc<RefCell<Vec<Asked>>>,
}

impl FakeRenderer {
    /// The sources asked for so far, in order.
    pub fn asked(&self) -> Vec<String> {
        self.asked.borrow().iter().map(|a| a.0.clone()).collect()
    }

    /// Answers the render of `source` not answered yet; false when there is none.
    pub fn answer(&self, source: &str, answer: Result<Rendered, String>) -> bool {
        let mut asked = self.asked.borrow_mut();
        let Some(tx) = asked
            .iter_mut()
            .find(|a| a.0 == source && a.2.is_some())
            .and_then(|a| a.2.take())
        else {
            return false;
        };
        tx.send(answer).is_ok()
    }
}

impl Renderer for FakeRenderer {
    fn render(&self, source: &str, theme: &str) -> Answer {
        let (tx, rx) = oneshot::channel();
        self.asked
            .borrow_mut()
            .push((source.to_owned(), theme.to_owned(), Some(tx)));
        rx
    }
}

/// `#rrggbb` (alpha dropped: mermaid derives its other colours from these).
fn css(c: Rgba) -> String {
    let b = |v: f32| (v.clamp(0., 1.) * 255.).round() as u8;
    format!("#{:02x}{:02x}{:02x}", b(c.r), b(c.g), b(c.b))
}

/// The theme a diagram is drawn in, from the preview's tokens (the look's colours now): JSON
/// for the page ([`webkit`]) and part of the cache key. On the UI thread.
pub fn theme() -> String {
    let c = |t: look::Tok| css(t.rgba());
    let (bg, fg, dim) = (c(style::BG), c(style::FG), c(look::TEXT_DIM));
    let (node, border, alt) = (
        c(look::TOOLTIP_BG),
        c(look::BUTTON_BORDER),
        c(look::POPUP_BG),
    );
    let vars = serde_json::json!({
        "darkMode": true,
        "background": bg,
        "fontFamily": style::BODY_FONT,
        "fontSize": format!("{}px", style::BODY_SIZE),
        "primaryColor": node,
        "primaryTextColor": fg,
        "primaryBorderColor": border,
        "secondaryColor": alt,
        "secondaryTextColor": fg,
        "secondaryBorderColor": border,
        "tertiaryColor": c(look::PANEL_BG),
        "tertiaryTextColor": fg,
        "tertiaryBorderColor": border,
        "lineColor": dim,
        "textColor": fg,
        "mainBkg": node,
        "nodeBorder": border,
        "clusterBkg": c(look::PANEL_BG),
        "clusterBorder": border,
        "titleColor": fg,
        "edgeLabelBackground": bg,
        "noteBkgColor": alt,
        "noteTextColor": fg,
        "noteBorderColor": border,
        "actorBkg": node,
        "actorBorder": border,
        "actorTextColor": fg,
        "actorLineColor": dim,
        "signalColor": fg,
        "signalTextColor": fg,
        "labelBoxBkgColor": node,
        "labelBoxBorderColor": border,
        "labelTextColor": fg,
        "loopTextColor": fg,
        "activationBkgColor": alt,
        "activationBorderColor": border,
        "sequenceNumberColor": bg,
        "attributeBackgroundColorOdd": node,
        "attributeBackgroundColorEven": alt,
    });
    serde_json::json!({ "background": bg, "font": style::BODY_FONT, "vars": vars }).to_string()
}

/// A diagram's cache key: its source, theme and mermaid's version.
pub fn key(source: &str, theme: &str) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (VERSION, theme, source).hash(&mut h);
    format!("{:016x}", h.finish())
}

fn file(dir: &Path, key: &str, ext: &str) -> PathBuf {
    dir.join(format!("mermaid-{key}.{ext}"))
}

/// The cached diagram of `source` in `theme`, if rendered before. Reads the disk: off the UI
/// thread.
pub fn cached(source: &str, theme: &str) -> Option<Picture> {
    cached_in(&image::cache_dir(), source, theme)
}

fn cached_in(dir: &Path, source: &str, theme: &str) -> Option<Picture> {
    let key = key(source, theme);
    ["png", "svg"].into_iter().find_map(|ext| {
        let path = file(dir, &key, ext);
        let (w, h) = image::size(&path)?;
        let scale = if ext == "png" { SCALE } else { 1. };
        Some(Picture {
            path,
            size: (w / scale, h / scale),
        })
    })
}

/// `rendered` into the cache as `source`'s diagram in `theme`: its file and size. Writes the
/// disk: off the UI thread.
pub fn store(source: &str, theme: &str, rendered: &Rendered) -> Result<Picture, String> {
    store_in(&image::cache_dir(), source, theme, rendered)
}

fn store_in(dir: &Path, source: &str, theme: &str, rendered: &Rendered) -> Result<Picture, String> {
    use base64::Engine as _;
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let key = key(source, theme);
    let (ext, bytes) = match &rendered.png {
        Some(b64) => (
            "png",
            base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| format!("the diagram's PNG: {e}"))?,
        ),
        None => ("svg", rendered.svg.clone().into_bytes()),
    };
    let path = file(dir, &key, ext);
    let tmp = path.with_extension(format!("part{}", std::process::id()));
    std::fs::write(&tmp, &bytes)
        .and_then(|_| std::fs::rename(&tmp, &path))
        .map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(Picture {
        path,
        size: rendered.size,
    })
}

/// The mermaid sources of `rows`, in document order (nested ones too; repeats kept).
pub fn sources(rows: &[Row]) -> Vec<String> {
    fn walk(n: &Node, out: &mut Vec<String>) {
        match n {
            Node::Mermaid { source } => out.push(source.clone()),
            Node::Center(n) => walk(n, out),
            Node::List(l) => l
                .items
                .iter()
                .for_each(|i| i.nodes.iter().for_each(|n| walk(n, out))),
            Node::Quote(ns) | Node::Footnote { nodes: ns, .. } => {
                ns.iter().for_each(|n| walk(n, out))
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for r in rows {
        match &r.kind {
            RowKind::Node(n) => walk(n, &mut out),
            RowKind::Item { item, .. } => item.nodes.iter().for_each(|n| walk(n, &mut out)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagrams_are_cached_by_source_and_theme() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert_ne!(key("graph TD", "a"), key("graph TD", "b"));
        assert_ne!(key("graph TD", "a"), key("graph LR", "a"));
        assert_eq!(cached_in(dir, "graph TD", "t"), None);
        // a PNG at SCALE: its size in points
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend(400u32.to_be_bytes());
        png.extend(120u32.to_be_bytes());
        use base64::Engine as _;
        let rendered = Rendered {
            svg: String::new(),
            png: Some(base64::engine::general_purpose::STANDARD.encode(&png)),
            size: (200., 60.),
        };
        let stored = store_in(dir, "graph TD", "t", &rendered).unwrap();
        assert_eq!(stored.size, (200., 60.));
        assert_eq!(cached_in(dir, "graph TD", "t"), Some(stored));
        // no PNG: the SVG, at its own size
        let svg = Rendered {
            svg: "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"90\" height=\"30\"/>".into(),
            png: None,
            size: (90., 30.),
        };
        let stored = store_in(dir, "graph LR", "t", &svg).unwrap();
        assert!(stored.path.extension().is_some_and(|e| e == "svg"));
        assert_eq!(
            cached_in(dir, "graph LR", "t").map(|p| p.size),
            Some((90., 30.))
        );
    }
}
