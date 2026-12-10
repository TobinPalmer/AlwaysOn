//! Desktop integration: media/now-playing, volume, brightness, clipboard, notifications, apps &
//! windows (+GlazeWM), screen streaming + remote input, camera/mic streaming, talkback.
//!
//! All OS calls live in `platform` (Windows implementation; other OSes report `Unsupported`)
//! and are only ever called from `spawn_blocking` or dedicated threads.
// Most of the crate is only exercised by the Windows implementation.
#![cfg_attr(not(windows), allow(dead_code))]

use ao_core::{Ctx, ModRouter};

mod apps;
mod audio;
mod audio_route;
mod camera;
mod cliphist;
mod display;
mod input;
mod layouts;
mod loopback;
mod lyrics;
mod media;
mod misc;
mod notify_store;
mod platform;
mod screen;
mod sound;
mod stream;
mod util;

/// HTTP routes, mounted under `/api/v1` (behind auth).
pub fn router() -> ModRouter {
    axum::Router::new()
        .merge(media::routes())
        .merge(audio::routes())
        .merge(display::routes())
        .merge(misc::routes())
        .merge(notify_store::routes())
        .merge(cliphist::routes())
        .merge(apps::routes())
        .merge(layouts::routes())
        .merge(screen::routes())
        .merge(camera::routes())
        .merge(sound::routes())
        .merge(loopback::routes())
}

/// Register actions/capabilities and spawn background tasks. Must return quickly.
pub async fn start(ctx: Ctx) {
    platform::init_process();
    util::publish_idle_topics(&ctx);
    media::start(&ctx);
    audio::start(&ctx);
    display::start(&ctx);
    misc::start(&ctx);
    apps::start(&ctx);
    layouts::start(&ctx);
    screen::start(&ctx);
    camera::start(&ctx);
    sound::start(&ctx);
    loopback::start(&ctx);
}
