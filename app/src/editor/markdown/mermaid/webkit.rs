//! mermaid.js in one offscreen WKWebView (in no window, made on the first diagram, kept for the
//! app's life): a page of the bundled mermaid.js and `page.js`, loaded from a string (no URL, a
//! store in memory, nothing fetched). Each render is a `callAsyncJavaScript`; renders asked while
//! the page loads wait for it. WebKit runs the script in its own process; its answer comes back
//! on the main thread's run loop, into the render's channel.

use std::cell::RefCell;
use std::rc::Rc;

use block2::RcBlock;
use futures::channel::oneshot;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass as _, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_foundation::{NSError, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{
    WKContentWorld, WKNavigation, WKNavigationDelegate, WKWebView, WKWebViewConfiguration,
    WKWebsiteDataStore,
};
use serde::Deserialize;

use super::{Answer, Rendered, SCALE};

/// mermaid.js (MIT; `assets/mermaid/LICENSE`, NOTICE).
const MERMAID_JS: &str = include_str!("../../../../assets/mermaid/mermaid.min.js");
/// The page's own script.
const PAGE_JS: &str = include_str!("page.js");

type Reply = oneshot::Sender<Result<Rendered, String>>;

/// The page's state: loading (renders wait), up, or gone (its error).
#[derive(Clone, Debug, PartialEq)]
enum Ready {
    Loading,
    Up,
    Broken(String),
}

/// What the page and its delegate share.
pub struct Shared {
    ready: RefCell<Ready>,
    /// Renders waiting for the page: their script and reply.
    waiting: RefCell<Vec<(String, Reply)>>,
    /// The page's view, once made.
    web: RefCell<Option<Retained<WKWebView>>>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; Loaded does not implement Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "VimStormMermaidDelegate"]
    #[ivars = Rc<Shared>]
    struct Loaded;

    unsafe impl NSObjectProtocol for Loaded {}

    unsafe impl WKNavigationDelegate for Loaded {
        #[unsafe(method(webView:didFinishNavigation:))]
        fn finished(&self, _web: &WKWebView, _navigation: Option<&WKNavigation>) {
            let shared = self.ivars().clone();
            *shared.ready.borrow_mut() = Ready::Up;
            let waiting = std::mem::take(&mut *shared.waiting.borrow_mut());
            for (script, reply) in waiting {
                run(&shared, &script, reply);
            }
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_early(
            &self,
            _web: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.broke(error.localizedDescription().to_string());
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed_late(
            &self,
            _web: &WKWebView,
            _navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.broke(error.localizedDescription().to_string());
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn terminated(&self, _web: &WKWebView) {
            self.broke("WebKit's page stopped".into());
        }
    }
);

impl Loaded {
    fn new(mtm: MainThreadMarker, shared: Rc<Shared>) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(shared);
        // SAFETY: NSObject's init on a freshly allocated instance.
        unsafe { msg_send![super(this), init] }
    }

    /// The page is gone: what waits fails; the next render makes a new page.
    fn broke(&self, why: String) {
        let shared = self.ivars();
        *shared.ready.borrow_mut() = Ready::Broken(why.clone());
        for (_, reply) in std::mem::take(&mut *shared.waiting.borrow_mut()) {
            let _ = reply.send(Err(format!("mermaid did not load: {why}")));
        }
    }
}

struct Engine {
    shared: Rc<Shared>,
    _delegate: Retained<Loaded>,
}

thread_local! {
    static ENGINE: RefCell<Option<Engine>> = const { RefCell::new(None) };
}

impl Engine {
    fn new(mtm: MainThreadMarker) -> Engine {
        let shared = Rc::new(Shared {
            ready: RefCell::new(Ready::Loading),
            waiting: RefCell::default(),
            web: RefCell::default(),
        });
        let delegate = Loaded::new(mtm, shared.clone());
        // SAFETY: WebKit's constructors and setters, on the main thread (`mtm`).
        let web = unsafe {
            let config = WKWebViewConfiguration::new(mtm);
            config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
            let web = WKWebView::initWithFrame_configuration(
                WKWebView::alloc(mtm),
                NSRect::new(NSPoint::new(0., 0.), NSSize::new(1024., 768.)),
                &config,
            );
            web.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            let html = format!(
                "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body>\
                 <script>{MERMAID_JS}</script><script>{PAGE_JS}</script></body></html>"
            );
            web.loadHTMLString_baseURL(&NSString::from_str(&html), None);
            web
        };
        *shared.web.borrow_mut() = Some(web);
        Engine {
            shared,
            _delegate: delegate,
        }
    }
}

/// Renders `source` in `theme` (the page made first if there is none, or it broke).
pub fn render(source: &str, theme: &str) -> Answer {
    let (tx, rx) = oneshot::channel();
    let Some(mtm) = MainThreadMarker::new() else {
        let _ = tx.send(Err("diagrams are drawn on the main thread".into()));
        return rx;
    };
    let script = format!(
        "return await window.vsMermaid({}, {}, {SCALE});",
        serde_json::Value::String(source.to_owned()),
        serde_json::Value::String(theme.to_owned()),
    );
    ENGINE.with(|e| {
        let mut e = e.borrow_mut();
        let broken = e
            .as_ref()
            .is_some_and(|e| matches!(*e.shared.ready.borrow(), Ready::Broken(_)));
        if e.is_none() || broken {
            *e = Some(Engine::new(mtm));
        }
        let Some(engine) = e.as_ref() else { return };
        let ready = engine.shared.ready.borrow().clone();
        match ready {
            Ready::Up => run(&engine.shared, &script, tx),
            Ready::Loading => engine.shared.waiting.borrow_mut().push((script, tx)),
            Ready::Broken(why) => {
                let _ = tx.send(Err(format!("mermaid did not load: {why}")));
            }
        }
    });
    rx
}

/// What `page.js` answers.
#[derive(Deserialize)]
struct Reported {
    ok: bool,
    #[serde(default)]
    svg: String,
    #[serde(default)]
    png: Option<String>,
    #[serde(default)]
    w: f32,
    #[serde(default)]
    h: f32,
    #[serde(default)]
    error: String,
}

fn answer(text: Option<String>, error: Option<String>) -> Result<Rendered, String> {
    let Some(text) = text else {
        return Err(error.unwrap_or_else(|| "mermaid gave no answer".into()));
    };
    let r: Reported = serde_json::from_str(&text).map_err(|e| format!("mermaid's answer: {e}"))?;
    if !r.ok {
        return Err(r.error);
    }
    Ok(Rendered {
        svg: r.svg,
        png: r.png,
        size: (r.w, r.h),
    })
}

fn run(shared: &Shared, script: &str, reply: Reply) {
    let Some(web) = shared.web.borrow().clone() else {
        let _ = reply.send(Err("mermaid has no page".into()));
        return;
    };
    let reply = RefCell::new(Some(reply));
    let block = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        // SAFETY: WebKit's result (a string: page.js answers JSON) or error, on the main thread.
        let text = unsafe { value.as_ref() }
            .and_then(|v| v.downcast_ref::<NSString>().map(|s| s.to_string()));
        let error = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
        if let Some(reply) = reply.borrow_mut().take() {
            let _ = reply.send(answer(text, error));
        }
    });
    let mtm = MainThreadMarker::from(&*web);
    // SAFETY: on the main thread; WebKit copies the block. The page's own world: page.js's
    // `vsMermaid` is there.
    unsafe {
        web.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &NSString::from_str(script),
            None,
            None,
            &WKContentWorld::pageWorld(mtm),
            Some(&block),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_and_its_answers() {
        // the scripts are inlined in the page: none may end its <script> early
        assert!(!MERMAID_JS.contains("</script"));
        assert!(!PAGE_JS.contains("</script"));
        assert!(MERMAID_JS.contains(&format!("\"{}\"", super::super::VERSION)));
        let ok = answer(
            Some(r#"{"ok":true,"svg":"<svg/>","png":"AAA=","w":10,"h":5}"#.into()),
            None,
        );
        assert_eq!(
            ok,
            Ok(Rendered {
                svg: "<svg/>".into(),
                png: Some("AAA=".into()),
                size: (10., 5.)
            })
        );
        assert_eq!(
            answer(
                Some(r#"{"ok":false,"error":"Parse error on line 2"}"#.into()),
                None
            ),
            Err("Parse error on line 2".into())
        );
        assert_eq!(
            answer(None, Some("JS exception".into())),
            Err("JS exception".into())
        );
    }
}
