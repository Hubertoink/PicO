//! Intercept GTK3 trackpad pinches before WebKit's default page magnifier.
use gtk::{gdk, glib::Propagation, prelude::*};

pub fn install(window: tauri::WebviewWindow) -> tauri::Result<()> {
    window.clone().with_webview(move |platform| {
        intercept(&platform.inner(), move |phase, scale, x, y| {
            let _ = window.eval(format!("window.picoPinch?.('{phase}',{scale},{x},{y})"));
        });
    })
}

fn intercept(widget: &impl IsA<gtk::Widget>, send: impl Fn(&str, f64, f64, f64) + 'static) {
    widget.connect_event(move |_, event| {
        let Some(pinch) = event.downcast_ref::<gdk::EventTouchpadPinch>() else {
            return Propagation::Proceed;
        };
        // The gtk-rs is_phase() accessor collapses the four GDK phases into a bool.
        let raw: &gdk::ffi::GdkEventTouchpadPinch = pinch.as_ref();
        let phase = match i32::from(raw.phase) {
            gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_BEGIN => "begin",
            gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_UPDATE => "update",
            _ => "end",
        };
        let (x, y) = pinch.position();
        let scale = pinch.scale();
        if x.is_finite() && y.is_finite() && scale.is_finite() {
            send(phase, scale, x, y);
        }
        Propagation::Stop
    });
}

#[test]
#[ignore = "requires a GTK display, run under Xvfb"]
fn touchpad_zoom_intercept() {
    use std::{cell::RefCell, rc::Rc};
    gtk::init().unwrap();
    let view = gtk::DrawingArea::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let output = calls.clone();
    intercept(&view, move |phase, scale, x, y| {
        output.borrow_mut().push((phase.to_owned(), scale, x, y));
    });
    for (phase, scale) in [(0, 1.), (1, 1.5), (1, 2.), (2, 2.)] {
        let mut event = gdk::Event::new(gdk::EventType::TouchpadPinch);
        let raw: &mut gdk::ffi::GdkEventTouchpadPinch = event
            .downcast_mut::<gdk::EventTouchpadPinch>()
            .unwrap()
            .as_mut();
        raw.phase = phase;
        raw.n_fingers = 2;
        raw.scale = scale;
        raw.x = 452.;
        raw.y = 241.;
        assert!(view.emit_by_name::<bool>("event", &[&event]));
    }
    let calls = calls.borrow();
    assert_eq!(calls.len(), 4);
    assert_eq!(calls[0].0, "begin");
    assert_eq!(calls[2], ("update".to_owned(), 2., 452., 241.));
    assert_eq!(calls[3].0, "end");
}
