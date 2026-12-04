//! The view's own text field: the Launch box's note, the CommentBox's draft and the Card page's
//! comment composer type in a native [`TextArea`] (macOS editing: selection, ⌥ / ⌘ moves, ↑ ↓ by row, a click places the caret,
//! undo, IME, ⌘C / ⌘X / ⌘V of any length, soft wrap), as Chat's composer does in its slot
//! ([`super::slot`]). Its text and caret go to the bridge as numbered `draft`s, a burst told once
//! it rests ([`DRAFT_REST`]) and always before a key the layer takes from it: ⏎ (Launch, Send),
//! Esc, Tab, a ⌘ or ⌃ chord (⌃R, ⌃P), and in the Launch box ↑ on its first row / ↓ on its last
//! (the workflow). ⇧⏎ is a new line. The layer's text comes into it when the field becomes the
//! layer's (a kept draft back) or it is the layer's own change: a tree whose `seq` is older than
//! the last draft sent was drawn before it.
//!
//! The keyboard goes into it as into the layer's terminal ([`FactoryView::wanted_terminal`]): the
//! view keeps it while the layer is up, the field inside it; on a Card page (the main slot's or
//! the Board's popup's, no layer up) while its tree says the composer has the keys.

use std::time::Duration;

use gpui_kit::{
    AppContext as _, Context, Entity, FocusHandle, Focusable as _, KeyDownEvent, Subscription,
    Task, Window,
};

use super::FactoryView;
use super::protocol::{Node, Slot, UserInput};
use crate::kit::{TextArea, TextAreaEvent, TextAreaStyle};

/// A burst of typing is told the layer once it rests this long.
const DRAFT_REST: Duration = Duration::from_millis(120);
/// A field row (the boxes' 16) and its rows: three at the least, then it grows to twelve and
/// scrolls.
pub(super) const LINE_H: f32 = 16.;
const ROWS: (f32, f32) = (3., 12.);

/// Where the field is drawn: in the top layer, or in a Card page's composer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Holder {
    Layer,
    Page,
}

pub(super) struct LayerField {
    area: Entity<TextArea>,
    /// The layer or page whose field it is now (its id); None: no field up.
    owner: Option<String>,
    holder: Holder,
    /// Its tree gives it the keyboard (a layer's always; a page's while its composer has them).
    keys: bool,
    /// ↑ on its first row and ↓ on its last are the layer's (the Launch box's workflow).
    edges: bool,
    /// The last draft number sent and the bridge's start it went to (a new bridge counts anew).
    seq: u64,
    seq_start: u64,
    /// Typed and not told yet; told once it rests or before a key.
    dirty: bool,
    /// The caret last told the layer (characters).
    told_caret: Option<usize>,
    _flush: Option<Task<()>>,
    _changed: Subscription,
    _moved: Subscription,
}

/// What the layer says of its field.
struct Wanted {
    owner: String,
    text: String,
    caret: Option<usize>,
    seq: u64,
    placeholder: String,
    edges: bool,
    holder: Holder,
    keys: bool,
}

/// The top layer's field: the Launch box's note, the CommentBox's draft; none for another layer.
fn wanted(layer: &Node) -> Option<Wanted> {
    match layer {
        Node::LaunchBox { id, props } => Some(Wanted {
            owner: id.clone().unwrap_or_else(|| "launch".into()),
            text: props.draft.clone(),
            caret: props.caret,
            seq: props.seq,
            placeholder: props.placeholder.clone().unwrap_or_default(),
            edges: true,
            holder: Holder::Layer,
            keys: true,
        }),
        Node::CommentBox { id, props } => Some(Wanted {
            owner: id.clone().unwrap_or_else(|| "comment".into()),
            text: props.draft.clone(),
            caret: props.caret,
            seq: props.seq,
            placeholder: props.placeholder.clone().unwrap_or_default(),
            edges: false,
            holder: Holder::Layer,
            keys: true,
        }),
        _ => None,
    }
}

/// A Card page's comment composer: the keyboard its while the page says so.
fn wanted_page(page: &Node) -> Option<Wanted> {
    let Node::CardPage { id, props } = page else {
        return None;
    };
    let c = &props.composer;
    Some(Wanted {
        owner: page_owner(id.as_deref()),
        text: c.text.clone(),
        caret: c.caret,
        seq: c.seq,
        placeholder: c.placeholder.clone(),
        edges: false,
        holder: Holder::Page,
        keys: c.focused,
    })
}

/// The field's owner on the Card page `id`.
pub(super) fn page_owner(id: Option<&str>) -> String {
    id.unwrap_or("card-page").to_owned()
}

impl LayerField {
    pub(super) fn new(cx: &mut Context<FactoryView>) -> Self {
        let area = cx.new(|cx| {
            TextArea::new(cx).borderless().style(TextAreaStyle {
                line_height: LINE_H,
                pad_x: 0.,
                pad_y: 0.,
                ..TextAreaStyle::field()
            })
        });
        let changed = cx.subscribe(&area, |v: &mut FactoryView, _, _: &TextAreaEvent, cx| {
            v.layer_field_typed(cx)
        });
        // the caret moved alone (a click, ← →): told as a draft too
        let moved = cx.observe(&area, |v: &mut FactoryView, a, cx| {
            let f = &v.layer_field;
            if f.owner.is_some() && Some(caret_chars(a.read(cx))) != f.told_caret && !f.dirty {
                v.layer_field_typed(cx);
            }
        });
        LayerField {
            area,
            owner: None,
            holder: Holder::Layer,
            keys: false,
            edges: false,
            seq: 0,
            seq_start: 0,
            dirty: false,
            told_caret: None,
            _flush: None,
            _changed: changed,
            _moved: moved,
        }
    }

    /// The field to draw in `holder`, while it is that one's: its owner and the area.
    pub(super) fn drawn(&self, holder: Holder) -> Option<(String, Entity<TextArea>)> {
        self.owner
            .clone()
            .filter(|_| self.holder == holder)
            .map(|o| (o, self.area.clone()))
    }

    /// The field (tests: type in it as AppKit would).
    pub(super) fn area(&self) -> Entity<TextArea> {
        self.area.clone()
    }

    /// Its focus handle while its layer or page gives it the keyboard: the keyboard goes there.
    pub(super) fn focus(&self, cx: &gpui_kit::App) -> Option<FocusHandle> {
        self.owner
            .as_ref()
            .filter(|_| self.keys)
            .map(|_| self.area.read(cx).focus_handle(cx))
    }

    fn has_keys(&self, window: &Window, cx: &gpui_kit::App) -> bool {
        self.area.read(cx).focus_handle(cx).is_focused(window)
    }
}

impl FactoryView {
    /// The layer's field changed: told once typing rests.
    fn layer_field_typed(&mut self, cx: &mut Context<Self>) {
        self.layer_field.dirty = true;
        self.layer_field._flush = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(DRAFT_REST).await;
            let _ = this.update(cx, |v, cx| v.flush_layer_field(cx));
        }));
    }

    /// The field's text told the layer now, numbered, if it changed since.
    pub(super) fn flush_layer_field(&mut self, cx: &mut Context<Self>) {
        self.layer_field._flush = None;
        if !self.layer_field.dirty || self.layer_field.owner.is_none() {
            return;
        }
        self.layer_field.dirty = false;
        let start = self.starts();
        let f = &mut self.layer_field;
        if start != f.seq_start {
            f.seq_start = start;
            f.seq = 0;
        }
        f.seq += 1;
        let area = f.area.read(cx);
        let (text, caret) = (area.text().to_owned(), caret_chars(area));
        f.told_caret = Some(caret);
        let seq = f.seq;
        self.send_input(
            UserInput::Draft {
                text,
                seq,
                caret: Some(caret),
            },
            cx,
        );
    }

    /// The top layer's field, else the shown Card page's (the Board's popup's first): its text
    /// into the area when it becomes theirs or it is their own change, its placeholder; gone
    /// with them (what was typed was told before the key, click or blur that closed them).
    pub(super) fn follow_layer_field(&mut self, cx: &mut Context<Self>) {
        let found = if self.layer_up() {
            self.layer.as_ref().and_then(|(_, _, n)| wanted(n))
        } else if self.shown {
            [Slot::Popup, Slot::Main]
                .iter()
                .find_map(|s| self.trees.get(s).and_then(|(_, _, n)| wanted_page(n)))
        } else {
            None
        };
        let start = self.starts();
        let f = &mut self.layer_field;
        let Some(w) = found else {
            f.owner = None;
            f.dirty = false;
            f._flush = None;
            return;
        };
        let switched = f.owner.as_ref() != Some(&w.owner) || start != f.seq_start;
        let stale = !switched && w.seq < f.seq;
        let adopt = switched || (!f.dirty && !stale);
        let told = f.area.update(cx, |a, cx| {
            a.set_grow(ROWS.0 * LINE_H, ROWS.1 * LINE_H, cx);
            a.set_placeholder(w.placeholder, cx);
            if adopt && a.text() != w.text {
                let at = super::field::caret_byte(&w.text, w.caret);
                a.set_text(w.text, cx);
                a.set_cursor(at, cx);
                return Some(caret_chars(a));
            }
            None
        });
        // the layer knows where it put the caret: not told back
        if told.is_some() || switched {
            f.told_caret = told.or_else(|| Some(caret_chars(f.area.read(cx))));
        }
        if switched {
            f.seq_start = start;
            f.seq = w.seq;
            f.dirty = false;
            f._flush = None;
        }
        f.owner = Some(w.owner);
        f.edges = w.edges;
        f.holder = w.holder;
        f.keys = w.keys;
    }

    /// Keys the field never takes while it has the keyboard: the layer's (⏎ launches or sends;
    /// in the Launch box ↑ on the first row and ↓ on the last pick the workflow), told after the
    /// field's text.
    pub(super) fn layer_field_capture(
        &mut self,
        ev: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let f = &self.layer_field;
        if !f.has_keys(window, cx) || f.area.read(cx).composing() {
            return;
        }
        let Some(key) = crate::kit::notation(ev) else {
            return;
        };
        // ⌘C with nothing selected in the field: the words selected on the screen (the Card
        // page's), as before the field had the keys
        if key == "<D-c>"
            && f.area.read(cx).selection().is_empty()
            && super::select::copy_selection(cx)
        {
            cx.stop_propagation();
            return;
        }
        let take = match key.as_str() {
            "<CR>" => true,
            "<Up>" | "<Down>" => {
                let (edges, up) = (f.edges, key == "<Up>");
                edges
                    && self
                        .layer_field
                        .area
                        .update(cx, |a, _| a.at_edge_row(up, window))
            }
            _ => false,
        };
        if take {
            cx.stop_propagation();
            self.flush_layer_field(cx);
            self.send_input(UserInput::Key { key }, cx);
        }
    }

    /// A key the field let through while it has the keyboard: the layer's when it is a chord,
    /// Esc or Tab (⌃R, ⌃P, Esc), never one that types (the field's IME types it). True when the
    /// field has the keyboard (the key is done with here).
    pub(super) fn layer_field_key(
        &mut self,
        key: &str,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.layer_field.has_keys(window, cx) {
            return false;
        }
        if super::slot::screen_key(key) {
            cx.stop_propagation();
            self.flush_layer_field(cx);
            self.send_input(
                UserInput::Key {
                    key: key.to_owned(),
                },
                cx,
            );
        }
        true
    }
}

/// The area's caret in characters, as the bridge counts them.
fn caret_chars(a: &TextArea) -> usize {
    a.text()[..a.cursor()].chars().count()
}
