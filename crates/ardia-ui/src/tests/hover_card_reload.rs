use std::sync::Arc;
use std::time::Duration;

use ardia_state::Action;
use ardia_state::model::TabLayout;
use gpui::{Modifiers, TestAppContext, point, px};

use super::pinned_close::{copy_here, top_apps_held_by_an_earlier_window};
use super::support::{Browser, tab_selector};

#[derive(Clone, Copy, PartialEq)]
enum OtherWindow {
    RunsThePage,
    PutItToSleep,
    WokeItAgain,
}

fn card_says_reload(
    cx: &mut TestAppContext,
    layout: TabLayout,
    [place, card]: [&'static str; 2],
    other: OtherWindow,
) -> bool {
    let (browser, [mail, _]) = top_apps_held_by_an_earlier_window(cx);
    browser.set_tab_layout(cx, layout);
    browser.settle_rows(cx);
    if other != OtherWindow::RunsThePage {
        browser.sleep_tabs(cx, vec![mail.clone()]);
        browser.redraw(cx);
    }
    if other == OtherWindow::WokeItAgain {
        browser.act(
            cx,
            Action::Navigate {
                tab: mail.clone(),
                input: "https://mail.example/".into(),
            },
        );
    }
    let copy = copy_here(&browser, &mail);
    assert!(browser.state().tabs[&copy].page.is_asleep());
    assert_eq!(
        ardia_state::pin_share::is_page_unloaded(&browser.state(), &copy),
        other == OtherWindow::PutItToSleep
    );
    browser.settle_rows(cx);
    let at = browser.drawn(cx, tab_selector(place, &copy)).center();
    let mut visual = browser.visual(cx);
    visual.simulate_mouse_move(at, None, Modifiers::none());
    visual.simulate_mouse_move(at + point(px(1.), px(0.)), None, Modifiers::none());
    let mut waited = 0;
    while visual.debug_bounds(card).is_none() {
        visual.executor().advance_clock(Duration::from_millis(10));
        visual.run_until_parked();
        waited += 10;
        assert!(waited < 2000, "{card} shows once the pointer rests");
    }
    visual.debug_bounds("hover-card-reload").is_some()
}

fn sidebar(cx: &mut TestAppContext, other: OtherWindow) -> bool {
    card_says_reload(cx, TabLayout::Sidebar, ["tile", "tab-hover-card"], other)
}

fn strip(cx: &mut TestAppContext, other: OtherWindow) -> bool {
    card_says_reload(cx, TabLayout::Top, ["strip-pin", "strip-hover-card"], other)
}

#[gpui::test]
fn the_sidebar_card_says_nothing_while_another_window_runs_the_page(cx: &mut TestAppContext) {
    assert!(!sidebar(cx, OtherWindow::RunsThePage));
}

#[gpui::test]
fn the_sidebar_card_says_it_once_the_page_sleeps_in_every_window(cx: &mut TestAppContext) {
    assert!(sidebar(cx, OtherWindow::PutItToSleep));
}

#[gpui::test]
fn the_sidebar_card_stops_saying_it_when_another_window_wakes_the_page(cx: &mut TestAppContext) {
    assert!(!sidebar(cx, OtherWindow::WokeItAgain));
}

#[gpui::test]
fn the_strip_card_says_nothing_while_another_window_runs_the_page(cx: &mut TestAppContext) {
    assert!(!strip(cx, OtherWindow::RunsThePage));
}

#[gpui::test]
fn the_strip_card_says_it_once_the_page_sleeps_in_every_window(cx: &mut TestAppContext) {
    assert!(strip(cx, OtherWindow::PutItToSleep));
}

#[gpui::test]
fn the_strip_card_stops_saying_it_when_another_window_wakes_the_page(cx: &mut TestAppContext) {
    assert!(!strip(cx, OtherWindow::WokeItAgain));
}

fn sidebar_kept_after_sleeping(cx: &mut TestAppContext, pinned: bool) -> bool {
    let (browser, [mail, _]) = top_apps_held_by_an_earlier_window(cx);
    let elsewhere = browser.state().tabs[&mail].window_id.clone();
    let plain = browser
        .host
        .store()
        .dispatch(Action::NewTab {
            window: elsewhere,
            tab: ardia_state::NewTab {
                url: Some("https://plain.example/".into()),
                background: true,
                ..ardia_state::NewTab::default()
            },
        })
        .expect("a tab")
        .tab
        .expect("its id");
    cx.run_until_parked();
    browser.redraw(cx);
    let drawn = |browser: &Browser, cx: &mut TestAppContext| {
        browser.view(cx, |view| view.sidebar_drawn().expect("a drawn sidebar"))
    };
    let before = drawn(&browser, cx);
    let tab = if pinned { mail } else { plain };
    browser.sleep_tabs(cx, vec![tab.clone()]);
    assert!(browser.state().tabs[&tab].page.is_asleep());
    browser.redraw(cx);
    Arc::ptr_eq(&before, &drawn(&browser, cx))
}

#[gpui::test]
fn only_a_page_this_window_lists_too_redraws_its_sidebar(cx: &mut TestAppContext) {
    assert!(sidebar_kept_after_sleeping(cx, false));
}

#[gpui::test]
fn a_shared_page_falling_asleep_elsewhere_redraws_this_sidebar(cx: &mut TestAppContext) {
    assert!(!sidebar_kept_after_sleeping(cx, true));
}
