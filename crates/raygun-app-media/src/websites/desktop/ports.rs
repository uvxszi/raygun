//! A WebView2 frame can receive a player command only on the UI thread. Keep the
//! COM references here, scoped to this site's current document. Never broadcast
//! a transfer token to the parent or to other frames.
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_4, ICoreWebView2Controller, ICoreWebView2Frame, ICoreWebView2Frame2,
    ICoreWebView2Frame7, ICoreWebView2WebMessageReceivedEventArgs,
};
use webview2_com::{
    FrameChildFrameCreatedEventHandler, FrameCreatedEventHandler,
    FrameWebMessageReceivedEventHandler, WebMessageReceivedEventHandler,
};
use windows::core::{HSTRING, Interface, PWSTR};

use super::{Site, page_message};

// None represents the main document.
type Frames = Vec<(String, Option<ICoreWebView2Frame2>)>;
thread_local! {
    static PORTS: RefCell<HashMap<String, Frames>> = RefCell::new(HashMap::new());
}

pub(super) fn clear(label: &str) {
    PORTS.with_borrow_mut(|ports| {
        ports.remove(label);
    });
}

fn remember(label: &str, id: &str, handle: Option<ICoreWebView2Frame2>) {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return;
    }
    PORTS.with_borrow_mut(|ports| {
        let frames = ports.entry(label.to_owned()).or_default();
        frames.retain(|(old, _)| old != id);
        frames.push((id.to_owned(), handle));
        if frames.len() > 32 {
            frames.remove(0);
        }
    });
}

pub(super) fn send(window: &WebviewWindow, command: serde_json::Value) {
    let label = window.label().to_owned();
    let _ = window.with_webview(move |platform| {
        let frame = PORTS.with_borrow(|ports| {
            ports
                .get(&label)?
                .iter()
                .find(|(id, _)| command["frame"].as_str() == Some(id.as_str()))
                .map(|(_, frame)| frame.clone())
        });
        let Some(frame) = frame else { return };
        let json = HSTRING::from(command.to_string());
        // SAFETY: Both the controller and its frame objects are used only on
        // WebView2's UI thread. Every command is data, never script.
        unsafe {
            let result = match frame {
                Some(frame) => frame.PostWebMessageAsJson(&json),
                None => platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|web| web.PostWebMessageAsJson(&json)),
            };
            if let Err(error) = result {
                tracing::debug!(%error, "the player frame closed");
            }
        }
    });
}

type Hear = dyn Fn(
    Option<ICoreWebView2Frame2>,
    &ICoreWebView2WebMessageReceivedEventArgs,
) -> windows::core::Result<()>;

/// Players can be nested inside multiple cross-origin frames. Give each one a
/// channel of its own. Older WebView2 builds support only first-level frames.
fn listen(frame: ICoreWebView2Frame, hear: Rc<Hear>, depth: u8) -> windows::core::Result<()> {
    let Ok(frame) = frame.cast::<ICoreWebView2Frame2>() else {
        return Ok(());
    };
    let own = hear.clone();
    let handler = FrameWebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
        if let (Some(sender), Some(args)) = (sender, args) {
            own(Some(sender.cast::<ICoreWebView2Frame2>()?), &args)?;
        }
        Ok(())
    }));
    let mut token = 0i64;
    // SAFETY: add_messages and frame-created callbacks run on the UI thread.
    unsafe {
        frame.add_WebMessageReceived(&handler, &mut token)?;
        if depth < 8
            && let Ok(frame) = frame.cast::<ICoreWebView2Frame7>()
        {
            let child = FrameChildFrameCreatedEventHandler::create(Box::new(move |_, args| {
                if let Some(frame) = args.and_then(|args| args.Frame().ok()) {
                    listen(frame, hear.clone(), depth + 1)?;
                }
                Ok(())
            }));
            frame.add_FrameCreated(&child, &mut token)?;
        }
    }
    Ok(())
}

pub(super) unsafe fn add_messages(
    controller: &ICoreWebView2Controller,
    site: Arc<Site>,
    app: AppHandle,
    label: String,
) -> windows::core::Result<()> {
    // SAFETY: the caller installs all handlers on this webview's UI thread.
    unsafe {
        let webview = controller.CoreWebView2()?;
        let hear: Rc<Hear> = Rc::new(move |sender, args| {
            let mut source = PWSTR::null();
            args.Source(&mut source)?;
            let source = webview2_com::take_pwstr(source);
            let mut json = PWSTR::null();
            args.WebMessageAsJson(&mut json)?;
            let json = webview2_com::take_pwstr(json);
            if let Some(window) = app.get_webview_window(&label)
                && let Some(message) = page_message(&json)
            {
                if matches!(
                    message.get("type").and_then(|v| v.as_str()),
                    Some("videos" | "videoMenu" | "images" | "imageMenu")
                ) && let Some(id) = message.get("frame").and_then(|v| v.as_str())
                {
                    remember(&label, id, sender);
                }
                site.take_message(&window, &source, &message);
            }
            Ok(())
        });
        let of_page = hear.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            args.map_or(Ok(()), |args| of_page(None, &args))
        }));
        let mut token = 0i64;
        webview.add_WebMessageReceived(&handler, &mut token)?;
        let frames = FrameCreatedEventHandler::create(Box::new(move |_, args| {
            if let Some(frame) = args.and_then(|args| args.Frame().ok()) {
                listen(frame, hear.clone(), 1)?;
            }
            Ok(())
        }));
        webview
            .cast::<ICoreWebView2_4>()?
            .add_FrameCreated(&frames, &mut token)?;
    }
    Ok(())
}
