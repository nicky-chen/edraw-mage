//! 浏览器入口：让同一套前端在普通浏览器里也能驱动真实的 Rust 引擎。
//!
//! 引擎在 Rust 后端，浏览器页面里没有它；这里用 axum 提供静态前端与
//! `POST /ipc/:command`，请求体就是 Tauri `invoke` 的参数对象，处理函数与桌面端完全相同。
//! 桌面端启动时在同一端口（[`DEFAULT_WEBUI_PORT`]）用内嵌前端起这份服务，共享同一份引擎状态与数据库；
//! `--webui` 联调模式则从 `dist/` 取前端、可指定独立数据库。只监听 127.0.0.1，没有登录鉴权。

use std::{path::PathBuf, sync::Arc};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use tower_http::services::ServeDir;

use crate::{
    commands,
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};

#[cfg(test)]
use crate::commands::COMMAND_NAMES;

/// 命令处理函数：拿状态锁、解析入参、调与桌面端相同的处理函数。
type Handler = fn(&SharedState, Value) -> AppResult<Vec<u8>>;

/// 与 Tauri `invoke(cmd, args)` 同一约定：`body` 是「参数名 → 值」的对象，按参数名取出真正的入参。
/// 参数名必须与 `#[tauri::command]` 函数的形参名一致；没有入参的命令传空串。
fn bridge<Req: DeserializeOwned, Res: Serialize>(
    state: &SharedState,
    body: Value,
    arg: &str,
    handle: fn(&mut EngineState, Req) -> AppResult<Res>,
) -> AppResult<Vec<u8>> {
    let mut body = body;
    let raw = if arg.is_empty() {
        Value::Null
    } else {
        body.get_mut(arg).map(Value::take).unwrap_or(Value::Null)
    };
    let req = serde_json::from_value(raw)
        .map_err(|err| AppError::InvalidInput(format!("参数 {arg} 缺失或格式不正确: {err}")))?;
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    let res = handle(&mut guard, req)?;
    drop(guard);
    Ok(serde_json::to_vec(&res)?)
}

/// 路由表：命令名 → 处理函数。必须覆盖 `COMMAND_NAMES` 的每一项（有测试断言）。
pub fn routes() -> &'static [(&'static str, Handler)] {
    &[
        ("app_info", |_state, _body| {
            let res = commands::handle_app_info()?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("doc_new", |state, body| {
            bridge(state, body, "req", commands::doc::handle_doc_new)
        }),
        ("doc_restore", |state, body| {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            let mut result = commands::doc::handle_doc_restore(&mut guard)?;
            drop(guard);
            if body["compact"] == true {
                if let Some(scene) = &mut result {
                    commands::doc::pack_scene(scene, body["flat"] == true);
                }
            }
            Ok(serde_json::to_vec(&result)?)
        }),
        ("doc_list", |state, _body| {
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::doc::handle_doc_list(&guard)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("doc_open", |state, body| {
            let req = serde_json::from_value(body["req"].clone())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            let mut result = commands::doc::handle_doc_open(&mut guard, req)?;
            drop(guard);
            if body["compact"] == true {
                commands::doc::pack_scene(&mut result.scene, body["flat"] == true);
            }
            Ok(serde_json::to_vec(&result)?)
        }),
        ("doc_close", |state, body| {
            bridge(state, body, "req", commands::doc::handle_doc_close)
        }),
        ("doc_set_tags", |state, body| {
            bridge(state, body, "req", commands::doc::handle_doc_set_tags)
        }),
        ("doc_thumbnail", |state, body| {
            let req = serde_json::from_value(body["req"].clone())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::doc::handle_doc_thumbnail(&guard, req)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("scene_get", |state, body| {
            bridge(state, body, "req", |state, req| {
                commands::doc::handle_scene_get(state, req)
            })
        }),
        ("text_insert", |state, body| {
            bridge(state, body, "req", commands::edit::handle_text_insert)
        }),
        ("connector_insert", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::arrange::handle_connector_insert,
            )
        }),
        ("connected_shape_insert", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::arrange::handle_connected_shape_insert,
            )
        }),
        ("selection_all", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_selection_all)
        }),
        ("arrange", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_arrange)
        }),
        // 只读的目录类命令：不碰引擎状态，解析出入参直接调处理函数
        ("saved_themes", |state, body| {
            bridge(state, body, "req", commands::theme::handle_saved_themes)
        }),
        ("saved_styles", |state, body| {
            bridge(state, body, "req", commands::theme::handle_saved_styles)
        }),
        ("quick_style_catalog", |_state, body| {
            let raw = body.get("req").cloned().unwrap_or(Value::Null);
            let req = serde_json::from_value(raw).map_err(|err| {
                AppError::InvalidInput(format!("参数 req 缺失或格式不正确: {err}"))
            })?;
            let res = commands::theme::handle_quick_style_catalog(req)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("clipboard", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_clipboard)
        }),
        ("page", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_page)
        }),
        ("nav_back", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_nav_back)
        }),
        ("nav_forward", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_nav_forward)
        }),
        ("set_read_only", |state, body| {
            bridge(state, body, "req", commands::doc::handle_set_read_only)
        }),
        ("view_drill", |state, body| {
            bridge(state, body, "req", commands::doc::handle_view_drill)
        }),
        ("element_style_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::style::handle_element_style_set,
            )
        }),
        ("text_style_set", |state, body| {
            bridge(state, body, "req", commands::style::handle_text_style_set)
        }),
        ("text_commit", |state, body| {
            bridge(state, body, "req", commands::style::handle_text_commit)
        }),
        ("style_copy", |state, body| {
            bridge(state, body, "req", commands::style::handle_style_copy)
        }),
        ("theme_preview", |state, body| {
            bridge(state, body, "req", commands::theme::handle_theme_preview)
        }),
        ("theme_apply", |state, body| {
            bridge(state, body, "req", commands::theme::handle_theme_apply)
        }),
        ("theme_catalog", |_state, _body| {
            let res = commands::theme::handle_theme_catalog();
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("font_families", |state, _body| {
            let state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::theme::handle_font_families(&state)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("view_preferences", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::settings::handle_view_preferences,
            )
        }),
        ("app_settings_get", |state, _body| {
            let state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::settings::handle_app_settings_get(&state)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("style_default_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::settings::handle_style_default_set,
            )
        }),
        ("app_settings_set", |state, body| {
            bridge(
                state,
                body,
                "settings",
                commands::settings::handle_app_settings_set,
            )
        }),
        ("pages_render", |state, body| {
            let printing: Option<bool> = serde_json::from_value(body["printing"].clone())?;
            let state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::doc::handle_pages_render(&state, printing.unwrap_or_default())?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("slideshow_list", |state, _body| {
            let state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::slideshow::handle_slideshow_list(&state)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("slideshow_save", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::slideshow::handle_slideshow_save,
            )
        }),
        ("slideshow_remove", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::slideshow::handle_slideshow_remove,
            )
        }),
        ("glue_points_get", |state, body| {
            bridge(state, body, "req", commands::edit::handle_glue_points)
        }),
        ("symbol_catalog", |_state, _body| {
            let res = commands::symbols::handle_symbol_catalog();
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("stencil_import", |state, body| {
            bridge(state, body, "req", commands::symbols::handle_stencil_import)
        }),
        ("library_edit", |state, body| {
            bridge(state, body, "req", commands::symbols::handle_library_edit)
        }),
        ("symbol_save", |state, body| {
            bridge(state, body, "req", commands::symbols::handle_symbol_save)
        }),
        ("symbol_remove", |state, body| {
            bridge(state, body, "req", commands::symbols::handle_symbol_remove)
        }),
        ("element_insert", |state, body| {
            bridge(state, body, "req", commands::edit::handle_element_insert)
        }),
        ("selection_set", |state, body| {
            bridge(state, body, "req", commands::edit::handle_selection_set)
        }),
        ("selection_neighbor", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::edit::handle_selection_neighbor,
            )
        }),
        ("hover_guides", |state, body| {
            bridge(state, body, "req", commands::edit::handle_hover_guides)
        }),
        ("scene_hit", |state, body| {
            bridge(state, body, "req", commands::edit::handle_scene_hit)
        }),
        ("eraser_hits", |state, body| {
            bridge(state, body, "req", commands::edit::handle_eraser_hits)
        }),
        ("bucket_fill", |state, body| {
            bridge(state, body, "req", commands::edit::handle_bucket_fill)
        }),
        ("selection_pick", |state, body| {
            bridge(state, body, "req", commands::edit::handle_selection_pick)
        }),
        ("selection_marquee", |state, body| {
            bridge(state, body, "req", commands::edit::handle_selection_marquee)
        }),
        ("selection_by_kind", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::arrange::handle_selection_by_kind,
            )
        }),
        ("clipboard_export", |state, _body| {
            let mut state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::arrange::handle_clipboard_export(&mut state)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("clipboard_import", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::arrange::handle_clipboard_import,
            )
        }),
        ("scratch_list", |state, _body| {
            let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::arrange::handle_scratch_list(&mut guard)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("scratch_add", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_scratch_add)
        }),
        ("scratch_remove", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_scratch_remove)
        }),
        ("scratch_put", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_scratch_put)
        }),
        ("element_delete", |state, body| {
            bridge(state, body, "req", commands::edit::handle_element_delete)
        }),
        ("gesture_begin", |state, body| {
            bridge(state, body, "req", commands::edit::handle_gesture_begin)
        }),
        ("scene_interaction", |state, body| {
            bridge(state, body, "req", commands::edit::handle_scene_interaction)
        }),
        ("gesture_frame", |state, body| {
            bridge(state, body, "req", commands::edit::handle_gesture_frame)
        }),
        ("gesture_update", |state, body| {
            bridge(state, body, "req", commands::edit::handle_gesture_update)
        }),
        ("gesture_end", |state, body| {
            bridge(state, body, "req", commands::edit::handle_gesture_end)
        }),
        ("gesture_cancel", |state, body| {
            bridge(state, body, "req", commands::edit::handle_gesture_cancel)
        }),
        ("undo", |state, body| {
            bridge(state, body, "req", commands::edit::handle_undo)
        }),
        ("redo", |state, body| {
            bridge(state, body, "req", commands::edit::handle_redo)
        }),
        ("text_find", |state, body| {
            // 只读命令：处理函数拿不可变引用，这里把锁里的可变引用重借给它
            bridge(state, body, "req", |state, req| {
                commands::text_find::handle_text_find(state, req)
            })
        }),
        ("text_replace", |state, body| {
            bridge(state, body, "req", commands::text_find::handle_text_replace)
        }),
        ("doc_stats", |state, _body| {
            let state = state.lock().map_err(|_| AppError::StateLock)?;
            let res = commands::text_find::handle_doc_stats(&state)?;
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("template_insert", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::templates::handle_template_insert,
            )
        }),
        ("template_catalog", |state, body| {
            bridge(state, body, "req", |state, req| {
                commands::templates::handle_template_catalog(state, req)
            })
        }),
        ("doc_new_from_template", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::templates::handle_doc_new_from_template,
            )
        }),
        ("table_insert", |state, body| {
            bridge(state, body, "req", commands::table::handle_table_insert)
        }),
        ("vertical_text_render", |state, body| {
            bridge(state, body, "req", |_state, req| {
                commands::image::handle_vertical_text_render(req)
            })
        }),
        ("vector_text_render", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::image::handle_vector_text_render,
            )
        }),
        ("asset_upload", |state, body| {
            bridge(state, body, "req", commands::image::handle_asset_upload)
        }),
        ("qrcode_encode", |state, body| {
            bridge(state, body, "req", |_state, req| {
                commands::qrcode::handle_qrcode_encode(req)
            })
        }),
        ("element_link_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::element_meta::handle_element_link_set,
            )
        }),
        ("doc_comments", |state, body| {
            bridge(state, body, "req", commands::comments::handle_doc_comments)
        }),
        ("shape_data_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::shape_data::handle_shape_data_set,
            )
        }),
        ("element_attachments_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::attachments::handle_element_attachments_set,
            )
        }),
        ("element_note_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::element_meta::handle_element_note_set,
            )
        }),
        ("element_tooltip_set", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::element_meta::handle_element_tooltip_set,
            )
        }),
        // 打开链接不碰引擎状态：解析出入参直接调处理函数
        ("link_open", |_state, body| {
            let raw = body.get("req").cloned().unwrap_or(Value::Null);
            let req = serde_json::from_value(raw).map_err(|err| {
                AppError::InvalidInput(format!("参数 req 缺失或格式不正确: {err}"))
            })?;
            commands::element_meta::handle_link_open(req)?;
            serde_json::to_vec(&()).map_err(AppError::from)
        }),
        ("project", |state, body| {
            bridge(state, body, "req", commands::project::handle_project)
        }),
        ("smart_preview", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_smart_preview)
        }),
        ("structure_preview", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::arrange::handle_structure_preview,
            )
        }),
        ("layout_preview", |state, body| {
            bridge(state, body, "req", commands::arrange::handle_layout_preview)
        }),
        ("local_ai", |state, body| {
            bridge(state, body, "req", commands::ai::handle_local_ai)
        }),
        ("mermaid_parse", |state, body| {
            // 只读命令：处理函数拿不可变引用，这里把锁里的可变引用重借给它
            bridge(state, body, "req", |state, req| {
                commands::mermaid::handle_mermaid_parse(state, req)
            })
        }),
        ("mermaid_insert", |state, body| {
            bridge(state, body, "req", commands::mermaid::handle_mermaid_insert)
        }),
        ("outline_parse", |state, body| {
            // 只读命令：处理函数拿不可变引用，这里把锁里的可变引用重借给它
            bridge(state, body, "req", |state, req| {
                commands::outline::handle_outline_parse(state, req)
            })
        }),
        ("outline_insert", |state, body| {
            bridge(state, body, "req", commands::outline::handle_outline_insert)
        }),
        ("undo_to", |state, body| {
            bridge(state, body, "req", commands::history::handle_undo_to)
        }),
        ("redo_to", |state, body| {
            bridge(state, body, "req", commands::history::handle_redo_to)
        }),
        ("image_insert", |state, body| {
            bridge(state, body, "req", commands::image::handle_image_insert)
        }),
        ("image_replace_batch", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::image::handle_image_replace_batch,
            )
        }),
        ("image_replace", |state, body| {
            bridge(state, body, "req", commands::image::handle_image_replace)
        }),
        ("image_crop", |state, body| {
            bridge(state, body, "req", commands::image::handle_image_crop)
        }),
        ("asset_get", |state, body| {
            // 只读命令：处理函数拿不可变引用，这里把锁里的可变引用重借给它
            bridge(state, body, "req", |state, req| {
                commands::image::handle_asset_get(state, req)
            })
        }),
        ("screen_capture", |_state, _body| {
            Err(AppError::InvalidInput("请使用浏览器的屏幕选择器".into()))
        }),
        // 系统文件对话框只在桌面端有：联调桥里的页面用浏览器自己的文件选择框读图片
        ("image_pick_file", |_state, _body| {
            Err(AppError::InvalidInput(
                "浏览器联调桥没有系统文件对话框：请用页面上的文件选择".to_string(),
            ))
        }),
        // 按路径读文件也只有桌面端有（系统把文件拖进窗口时只给得出路径）：页面里的拖放直接给文件内容
        ("image_read_file", |_state, _body| {
            Err(AppError::InvalidInput(
                "浏览器联调桥读不了本地文件：请把图片拖进画布，或用页面上的文件选择".to_string(),
            ))
        }),
        // 应用内更新只在桌面端有（要换掉正在运行的程序）：页面里回「不可用」的快照，不报错
        ("updater_get_state", |_state, _body| {
            let res = crate::updater::UpdaterSnapshot::disabled(env!("CARGO_PKG_VERSION"));
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
        ("updater_check", |_state, _body| {
            Err(AppError::InvalidInput(
                "浏览器联调桥不能更新桌面应用：请在桌面端检查更新".to_string(),
            ))
        }),
        ("updater_install", |_state, _body| {
            Err(AppError::InvalidInput(
                "浏览器联调桥不能更新桌面应用：请在桌面端检查更新".to_string(),
            ))
        }),
        ("layer_add", |state, body| {
            bridge(state, body, "req", commands::layers::handle_layer_add)
        }),
        ("layer_set", |state, body| {
            bridge(state, body, "req", commands::layers::handle_layer_set)
        }),
        ("layer_move_elements", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::layers::handle_layer_move_elements,
            )
        }),
        ("layer_rename", |state, body| {
            bridge(state, body, "req", commands::layers::handle_layer_rename)
        }),
        ("layer_reorder", |state, body| {
            bridge(state, body, "req", commands::layers::handle_layer_reorder)
        }),
        ("layer_remove", |state, body| {
            bridge(state, body, "req", commands::layers::handle_layer_remove)
        }),
        ("symbol_sheet", |state, body| {
            bridge(
                state,
                body,
                "req",
                commands::symbol_sheet::handle_symbol_sheet,
            )
        }),
        ("path_edit", |state, body| {
            bridge(state, body, "req", commands::path_edit::handle_path_edit)
        }),
        ("ports_edit", |state, body| {
            bridge(state, body, "req", commands::ports::handle_ports_edit)
        }),
        // 另存为：联调桥没有系统对话框，界面走浏览器下载；这里只在入参给了 `path` 时直接写盘
        ("file_save", |state, body| {
            bridge(state, body, "req", |_state, req| {
                commands::export::handle_file_save_without_dialog(req)
            })
        }),
        // 图案 / 纹理的样式目录：只读、不碰引擎状态
        ("fill_tile_catalog", |_state, _body| {
            let res = commands::fill_tiles::handle_fill_tile_catalog();
            serde_json::to_vec(&res).map_err(AppError::from)
        }),
    ]
}

/// 返回原始字节的命令处理函数（导出文件）：拿状态锁、解析入参、调与桌面端相同的处理函数。
type BinaryHandler = fn(&SharedState, Value) -> AppResult<Vec<u8>>;

/// 返回原始字节的命令路由表：回 `application/octet-stream`，不走 JSON（SVG 是文本流、PDF 是二进制，
/// 塞进 JSON 数组体积要翻几倍）。与 [`routes`] 合起来必须覆盖 `COMMAND_NAMES` 的每一项（有测试断言）。
pub fn binary_routes() -> &'static [(&'static str, BinaryHandler)] {
    &[
        ("native_canvas", |state, mut body| {
            let req = serde_json::from_value(body["req"].take())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let items = commands::canvas::prepare(state, &req)?;
            crate::canvas::draw(req, items)
        }),
        ("export_svg", |state, body| {
            let req = body.get("req").cloned().unwrap_or(Value::Null);
            let req = serde_json::from_value(req).map_err(|err| {
                AppError::InvalidInput(format!("参数 req 缺失或格式不正确: {err}"))
            })?;
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            commands::export::handle_export_svg(&guard, req)
        }),
        ("export_flow_svg", |state, mut body| {
            let req = serde_json::from_value(body["req"].take())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            commands::export::handle_export_flow_svg(&guard, req)
        }),
        ("export_dxf", |state, mut body| {
            let req = serde_json::from_value(body["req"].take())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            commands::export::handle_export_dxf(&guard, req)
        }),
        ("export_pdf", |state, mut body| {
            let req = serde_json::from_value(body["req"].take())
                .map_err(|err| AppError::InvalidInput(err.to_string()))?;
            let guard = state.lock().map_err(|_| AppError::StateLock)?;
            commands::export::handle_export_pdf(&guard, req)
        }),
    ]
}

/// 直接生成 HTTP 响应的 JSON 字节，避免在锁内构造整页 Value、再到异步线程编码一次。
fn json_bytes(state: &SharedState, command: &str, body: Value) -> AppResult<Vec<u8>> {
    let (_, handler) = routes()
        .iter()
        .find(|(name, _)| *name == command)
        .ok_or_else(|| AppError::NotFound(format!("未知命令: {command}")))?;
    handler(state, body)
}

#[cfg(test)]
pub fn call(state: &SharedState, command: &str, body: Value) -> AppResult<Value> {
    Ok(serde_json::from_slice(&json_bytes(state, command, body)?)?)
}

/// 同步分发返回原始字节的命令（见 [`binary_routes`]）；不是这类命令返回 `None`。
#[cfg(test)]
pub fn call_binary(state: &SharedState, command: &str, body: Value) -> AppResult<Option<Vec<u8>>> {
    match binary_routes().iter().find(|(name, _)| *name == command) {
        Some((_, handler)) => handler(state, body).map(Some),
        None => Ok(None),
    }
}

/// 日常 WebUI 预览（以及桌面端自带的浏览器入口）固定使用此端口。绑定失败时不探测或切换到其他端口。
pub const DEFAULT_WEBUI_PORT: u16 = 21680;

/// 前端构建产物目录：仓库根的 `dist/`。
pub fn dist_dir() -> PathBuf {
    // 多个联调实例可分别锁定自己的前端构建，避免旧引擎加载其他版本的请求。
    let dir = std::env::var_os("EDRAW_WEBUI_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("dist")
        });
    dir.canonicalize().unwrap_or(dir)
}

/// 桌面端自带的 WebUI 从内嵌前端里取出的一个文件：字节与 MIME 类型。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrontendFile {
    pub bytes: Vec<u8>,
    pub mime_type: String,
}

/// 带内嵌前端的路由：`/ipc/:command` 之外的请求交给 `lookup`（路径不带前导 `/`）。
/// 只有 `/` 与显式的 `index.html` 返回入口页；缺失的静态文件一律 404——不能把入口 HTML
/// 当成 JS/CSS 返回，重建前端后旧标签页会要已删除的 chunk，解析 HTML 会失败。
fn frontend_router<F>(state: SharedState, lookup: F) -> Router
where
    F: Fn(&str) -> Option<FrontendFile> + Send + Sync + 'static,
{
    use axum::{
        body::Body,
        http::{header, HeaderValue},
    };

    let lookup = Arc::new(lookup);
    ipc_router(state).fallback(move |uri: axum::http::Uri| {
        let lookup = lookup.clone();
        async move {
            let path = uri.path().trim_start_matches('/');
            let rel = if path.is_empty() { "index.html" } else { path };
            let Some(file) = lookup(rel) else {
                return (StatusCode::NOT_FOUND, "Not Found").into_response();
            };
            // 入口 HTML 必须每次回源校验（重建前端后要拿到新的 chunk 名字）；
            // `assets/` 下的文件名带内容哈希，可以永久缓存。
            let cache_control = if rel.starts_with("assets/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            let mut response = Response::new(Body::from(file.bytes));
            *response.status_mut() = StatusCode::OK;
            response.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_str(&file.mime_type)
                    .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
            );
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static(cache_control),
            );
            response
        }
    })
}

/// 启动带内嵌前端的 HTTP 服务（桌面端启动时顺带开的 WebUI 入口）：
/// 与联调桥共用同一批命令处理函数与同一份引擎状态。
pub async fn serve_frontend<F>(
    listener: tokio::net::TcpListener,
    state: SharedState,
    lookup: F,
) -> std::io::Result<()>
where
    F: Fn(&str) -> Option<FrontendFile> + Send + Sync + 'static,
{
    axum::serve(listener, frontend_router(state, lookup)).await
}

/// 只有 IPC 路由的 router（不含静态文件），`serve` 与 HTTP 层测试共用。
fn ipc_routes() -> Router<SharedState> {
    Router::new()
        .route("/ipc/{command}", post(ipc))
        // 50 MiB 工程的 Base64 包装；更细的单项限制在解码前检查。
        .layer(axum::extract::DefaultBodyLimit::max(68 * 1024 * 1024))
}

fn ipc_router(state: SharedState) -> Router {
    ipc_routes().with_state(state)
}

/// 在本机回环地址上监听。单独一步：端口被占时在这里就报错，调用方等它成功了再报「已启动」。
pub async fn bind(port: u16) -> std::io::Result<tokio::net::TcpListener> {
    tokio::net::TcpListener::bind(("127.0.0.1", port)).await
}

/// 启动联调桥（阻塞直到进程结束）：`edraw-mage --webui [port]`，监听由 [`bind`] 建好。
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: SharedState,
    dist_dir: PathBuf,
) -> std::io::Result<()> {
    let app = ipc_routes()
        .route("/mcp", post(crate::mcp::bridge_mcp))
        .with_state(state)
        .fallback_service(ServeDir::new(dist_dir).append_index_html_on_directories(true));
    axum::serve(listener, app).await
}

/// 一次 IPC 的应答：JSON，或者导出文件的原始字节。
enum Reply {
    Json(Vec<u8>),
    Bytes(Vec<u8>),
}

async fn ipc(
    Path(command): Path<String>,
    State(state): State<SharedState>,
    // 无请求体（如 scene_get）时为 None；有则必须是合法 JSON。
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(body)| body).unwrap_or_else(|| json!({}));
    // 引擎是同步代码且可能较重（布线、排版），放到阻塞线程池，避免卡住异步调度。
    let reply = tokio::task::spawn_blocking(move || {
        if let Some((_, handler)) = binary_routes().iter().find(|(name, _)| *name == command) {
            return handler(&state, body).map(Reply::Bytes);
        }
        json_bytes(&state, &command, body).map(Reply::Json)
    })
    .await
    .unwrap_or(Err(AppError::StateLock));
    match reply {
        Ok(Reply::Json(bytes)) => (
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            bytes,
        )
            .into_response(),
        Ok(Reply::Bytes(bytes)) => (
            [(axum::http::header::CONTENT_TYPE, "application/octet-stream")],
            bytes,
        )
            .into_response(),
        Err(error) => error.into_response(),
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let body = json!({ "code": self.code(), "message": self.to_string() });
        let status = match self {
            Self::NotFound(_) | Self::InvalidInput(_) => StatusCode::BAD_REQUEST,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(body)).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh() -> SharedState {
        Arc::new(std::sync::Mutex::new(EngineState::in_memory()))
    }

    #[test]
    fn bridge_routes_match_command_names() {
        let route_names: std::collections::BTreeSet<&str> = routes()
            .iter()
            .map(|(name, _)| *name)
            .chain(binary_routes().iter().map(|(name, _)| *name))
            .collect();
        let command_names: std::collections::BTreeSet<&str> =
            COMMAND_NAMES.iter().copied().collect();
        assert_eq!(
            route_names, command_names,
            "联调桥路由表（JSON + 原始字节）与 Tauri 命令列表不一致"
        );
        // 两张表各管一类，不该有命令同时出现在两边
        for (name, _) in binary_routes() {
            assert!(
                routes().iter().all(|(json, _)| json != name),
                "{name} 同时在两张路由表里"
            );
        }
    }

    #[test]
    fn export_commands_answer_with_raw_bytes_over_the_bridge() {
        let state = fresh();
        let svg = call_binary(&state, "export_svg", json!({ "req": {} })).expect_err("没有文档");
        assert_eq!(svg.code(), "not_found");
        call(&state, "doc_new", json!({ "req": { "title": "联调导出" } })).expect("doc_new");
        let svg = call_binary(&state, "export_svg", json!({ "req": {} }))
            .expect("export_svg")
            .expect("原始字节");
        let svg = String::from_utf8(svg).expect("SVG 是 UTF-8 文本");
        assert!(
            svg.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns="),
            "{svg}"
        );
        let pdf = call_binary(&state, "export_pdf", json!({}))
            .expect("export_pdf")
            .expect("原始字节");
        assert!(pdf.starts_with(b"%PDF-"));
        // JSON 那张表里没有它们；别的命令也不走字节通道
        assert!(call(&state, "export_pdf", json!({})).is_err());
        assert!(call_binary(&state, "scene_get", json!({}))
            .expect("不出错")
            .is_none());
    }

    #[test]
    fn file_save_on_the_bridge_only_writes_when_a_path_is_given() {
        let target =
            std::env::temp_dir().join(format!("edraw-bridge-save-{}", uuid::Uuid::new_v4()));
        let state = fresh();
        let skipped = call(
            &state,
            "file_save",
            json!({ "req": {
            "file_name": "x", "extension": "txt", "filter_name": "文本", "data": [1, 2, 3]
        } }),
        )
        .expect("不开对话框也不报错");
        assert_eq!(skipped, json!({ "saved": false, "path": null }));
        let written = call(
            &state,
            "file_save",
            json!({ "req": {
            "file_name": "x", "extension": "txt", "filter_name": "文本", "data": [1, 2, 3],
            "path": target.display().to_string()
        } }),
        )
        .expect("写盘");
        assert_eq!(written["saved"], true);
        assert_eq!(
            std::fs::read(format!("{}.txt", target.display())).expect("读回"),
            vec![1, 2, 3]
        );
        std::fs::remove_file(format!("{}.txt", target.display())).ok();
    }

    #[test]
    fn unknown_command_is_rejected() {
        let state = fresh();
        let err = call(&state, "nope", json!({})).expect_err("unknown");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn scene_without_document_is_a_not_found_error() {
        let state = fresh();
        let err = call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } })).expect_err("no doc");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn doc_new_then_scene_get_round_trips_through_json() {
        let state = fresh();
        let summary = call(
            &state,
            "doc_new",
            json!({ "req": { "template": "blank", "title": "联调桥文档" } }),
        )
        .expect("doc_new");
        assert_eq!(summary["doc"]["title"], "联调桥文档");
        assert_eq!(summary["doc"]["page_count"], 1);

        let scene =
            call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } })).expect("scene_get");
        assert_eq!(scene["page"]["name"], "页面-1");
        assert_eq!(scene["page"]["width"], 842.0);
        assert_eq!(scene["items"], json!([]));
    }

    #[test]
    fn templates_round_trip_over_the_bridge() {
        let state = fresh();
        let catalog = call(
            &state,
            "template_catalog",
            json!({ "req": { "zoom": 1.0 } }),
        )
        .expect("template_catalog");
        assert_eq!(catalog["categories"][0]["id"], "featured");
        assert_eq!(
            catalog["categories"][0]["subcategories"][0]["templates"][0]["id"],
            "weekly"
        );
        // 标题是可选字段：不带它就用引擎里的模板名
        let scene = call(
            &state,
            "doc_new_from_template",
            json!({ "req": { "template": "leave", "zoom": 1.0 } }),
        )
        .expect("doc_new_from_template");
        assert_eq!(scene["doc"]["title"], "请假审批流程");
        assert!(!scene["items"].as_array().expect("渲染项").is_empty());
        let scene = call(
            &state,
            "doc_new_from_template",
            json!({ "req": { "template": "leave", "zoom": 1.0, "title": "Leave approval" } }),
        )
        .expect("doc_new_from_template");
        assert_eq!(scene["doc"]["title"], "Leave approval");
        // 模板不存在：not_found，当前文档不动
        let err = call(
            &state,
            "doc_new_from_template",
            json!({ "req": { "template": "ghost", "zoom": 1.0 } }),
        )
        .expect_err("ghost");
        assert_eq!(err.code(), "not_found");
        let scene =
            call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } })).expect("scene_get");
        assert_eq!(scene["doc"]["title"], "Leave approval");
    }

    #[test]
    fn app_info_reports_version_over_bridge() {
        let state = fresh();
        let info = call(&state, "app_info", json!({})).expect("app_info");
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn app_error_serializes_code_and_message() {
        let err = AppError::InvalidInput("坏参数".to_string());
        let v = serde_json::to_value(&err).expect("serialize");
        assert_eq!(v["code"], "invalid_input");
        assert_eq!(v["message"], "无效输入: 坏参数");
    }

    #[test]
    fn missing_named_argument_is_an_input_error_and_leaves_state_untouched() {
        // 与 Tauri 一致：入参必须挂在形参名 `req` 下；整个对象当入参不会被悄悄接受。
        let state = fresh();
        let err = call(&state, "doc_new", json!({ "title": "放错位置" })).expect_err("missing req");
        assert_eq!(err.code(), "invalid_input");
        assert!(state.lock().unwrap().editor.is_none());
    }

    fn app() -> Router {
        ipc_router(fresh())
    }

    /// 对真实 axum 路由发一次 HTTP 请求（不监听端口），返回状态码与 JSON 体。
    /// 路由由调用方持有，多次请求之间共享同一份引擎状态。
    async fn http(app: &Router, method: &str, uri: &str, body: &str) -> (StatusCode, Value) {
        use tower::ServiceExt;

        let response = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(axum::body::Body::from(body.to_string()))
                    .expect("request"),
            )
            .await
            .expect("response");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, json)
    }

    #[tokio::test]
    async fn http_round_trip_matches_desktop_ipc_shapes() {
        let app = app();
        let (status, summary) = http(
            &app,
            "POST",
            "/ipc/doc_new",
            r#"{ "req": { "template": "blank", "title": "联调桥文档" } }"#,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(summary["doc"]["title"], "联调桥文档");

        let (status, scene) = http(
            &app,
            "POST",
            "/ipc/scene_get",
            r#"{ "req": { "zoom": 1.0 } }"#,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(scene["page"]["name"], "页面-1");
        assert_eq!(scene["items"], json!([]));
    }

    #[tokio::test]
    async fn http_errors_are_400_with_code_and_message() {
        let app = app();
        let (status, err) = http(
            &app,
            "POST",
            "/ipc/scene_get",
            r#"{ "req": { "zoom": 1.0 } }"#,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(err["code"], "not_found");

        let (status, err) = http(&app, "POST", "/ipc/nope", "{}").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(err["code"], "not_found");
    }

    #[tokio::test]
    async fn http_rejects_malformed_json_and_wrong_method() {
        let app = app();
        let (status, _) = http(&app, "POST", "/ipc/doc_new", "{ not json").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (status, _) = http(&app, "GET", "/ipc/app_info", "").await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    }

    // ---- 图片元素 ----

    /// 1×1 的 PNG（base64）：联调桥冒烟用的测试图。
    const PNG_DATA_URL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    #[test]
    fn images_round_trip_over_the_bridge() {
        let state = fresh();
        call(&state, "doc_new", json!({ "req": {} })).expect("doc_new");
        // 浏览器里：文件选择框读出 data URL → 插入；替换 / 取资源的 id 从场景里来
        let scene = call(
            &state,
            "image_insert",
            json!({ "req": { "data_url": PNG_DATA_URL, "x": 200.0, "y": 150.0, "zoom": 1.0, "name": "dot.png" } }),
        )
        .expect("image_insert");
        let item = &scene["items"][0];
        assert_eq!(item["kind"], "image");
        let href = item["href"].as_str().expect("图片渲染项带引用");
        let asset_id = href.strip_prefix("asset:").expect("引用以 asset: 开头");
        assert_eq!(scene["selection"]["ids"][0], item["id"]);
        // 画布按引用取字节：拿回去的 data URL 与送进去的一样
        let asset =
            call(&state, "asset_get", json!({ "req": { "id": asset_id } })).expect("asset_get");
        assert_eq!(asset["id"], asset_id);
        assert_eq!(asset["mime"], "image/png");
        assert_eq!(asset["data_url"], PNG_DATA_URL);
        // 替换：元素还是那一个，引用换成了新资源
        let replaced = call(
            &state,
            "image_replace",
            json!({ "req": { "id": item["id"], "data_url": PNG_DATA_URL, "zoom": 1.0 } }),
        )
        .expect("image_replace");
        assert_eq!(replaced["items"][0]["id"], item["id"]);
        assert_ne!(replaced["items"][0]["href"], href);
        // 不存在的资源
        let err =
            call(&state, "asset_get", json!({ "req": { "id": "nope" } })).expect_err("no such");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn the_bridge_never_captures_the_host_screen() {
        let err = call(&fresh(), "screen_capture", json!({"hide":true})).expect_err("unsupported");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn the_bridge_has_no_system_file_dialog() {
        // 联调桥里的页面用浏览器自己的文件选择框读图片；桌面端的对话框命令在这里明确报错
        let state = fresh();
        let err = call(&state, "image_pick_file", json!({})).expect_err("unsupported");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("文件选择"), "{err}");
    }

    #[test]
    fn the_bridge_does_not_read_local_files() {
        // 页面里的拖放直接带着文件内容走 image_insert；按路径读文件只属于桌面端
        let state = fresh();
        let err = call(
            &state,
            "image_read_file",
            json!({ "req": { "path": "/definitely/not/here.png" } }),
        )
        .expect_err("unsupported");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("本地文件"), "{err}");
    }

    /// 对真实 axum 路由发一次 HTTP 请求，返回状态码、`content-type` 与原始响应体。
    async fn http_raw(
        app: &Router,
        uri: &str,
        body: &str,
    ) -> (StatusCode, Option<String>, Vec<u8>) {
        use tower::ServiceExt;

        let response = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(axum::body::Body::from(body.to_string()))
                    .expect("request"),
            )
            .await
            .expect("response");
        let status = response.status();
        let content_type = response
            .headers()
            .get(axum::http::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body")
            .to_vec();
        (status, content_type, bytes)
    }

    #[tokio::test]
    async fn http_serves_export_files_as_octet_stream() {
        let app = app();
        // 没开文档：导出报 not_found，仍是 JSON 的错误体
        let (status, content_type, bytes) =
            http_raw(&app, "/ipc/export_svg", r#"{ "req": {} }"#).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        let err: Value = serde_json::from_slice(&bytes).expect("JSON 错误体");
        assert_eq!(err["code"], "not_found");

        http(
            &app,
            "POST",
            "/ipc/doc_new",
            r#"{ "req": { "template": "blank", "title": "联调导出" } }"#,
        )
        .await;

        let (status, content_type, bytes) = http_raw(
            &app,
            "/ipc/export_svg",
            r#"{ "req": { "transparent": true } }"#,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/octet-stream"));
        let svg = String::from_utf8(bytes).expect("SVG 文本");
        assert!(
            svg.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"),
            "{svg}"
        );
        assert!(svg.ends_with("</svg>"));

        let (status, content_type, bytes) = http_raw(&app, "/ipc/export_pdf", "{}").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/octet-stream"));
        assert!(bytes.starts_with(b"%PDF-"));

        // 入参格式不对照旧是 JSON 的 400
        let (status, content_type, _) =
            http_raw(&app, "/ipc/export_svg", r#"{ "req": "opaque" }"#).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(content_type.as_deref(), Some("application/json"));
    }

    #[test]
    fn cloned_shared_state_sees_the_same_engine() {
        let state = fresh();
        let other = state.clone();
        call(&other, "doc_new", json!({ "req": {} })).expect("doc_new");
        let scene =
            call(&state, "scene_get", json!({ "req": { "zoom": 1.0 } })).expect("scene_get");
        assert_eq!(scene["doc"]["title"], "未命名文档");
    }

    #[tokio::test]
    async fn embedded_frontend_serves_files_and_404s_missing_chunks() {
        use axum::body::Body;
        use tower::ServiceExt;

        let app = frontend_router(fresh(), |path| match path {
            "index.html" => Some(FrontendFile {
                bytes: b"<html>index</html>".to_vec(),
                mime_type: "text/html".into(),
            }),
            "assets/app.js" => Some(FrontendFile {
                bytes: b"console.log(1)".to_vec(),
                mime_type: "application/javascript".into(),
            }),
            _ => None,
        });
        let get = |uri: &'static str| {
            let app = app.clone();
            async move {
                let response = app
                    .oneshot(
                        axum::http::Request::builder()
                            .uri(uri)
                            .body(Body::empty())
                            .expect("request"),
                    )
                    .await
                    .expect("response");
                let status = response.status();
                let content_type = response
                    .headers()
                    .get(axum::http::header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                let cache_control = response
                    .headers()
                    .get(axum::http::header::CACHE_CONTROL)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                    .await
                    .expect("body")
                    .to_vec();
                (status, content_type, cache_control, bytes)
            }
        };

        // 根路径回入口页，且入口 HTML 不让浏览器缓存
        let (status, content_type, cache, body) = get("/").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type, "text/html");
        assert_eq!(cache, "no-cache");
        assert_eq!(body, b"<html>index</html>");

        // 内容带哈希的 assets 长缓存
        let (status, content_type, cache, body) = get("/assets/app.js").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type, "application/javascript");
        assert!(cache.contains("immutable"), "{cache}");
        assert_eq!(body, b"console.log(1)");

        // 缺失的静态文件绝不能回入口页：旧标签页要已删除的 chunk 时拿到 HTML 会解析失败
        let (status, _, _, _) = get("/assets/deadbeef.js").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn embedded_frontend_keeps_ipc_routes_working() {
        use axum::body::Body;
        use tower::ServiceExt;

        let app = frontend_router(fresh(), |path| {
            (path == "index.html").then(|| FrontendFile {
                bytes: b"<html></html>".to_vec(),
                mime_type: "text/html".into(),
            })
        });
        let response = app
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/ipc/app_info")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let info: Value = serde_json::from_slice(&bytes).expect("json");
        assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
    }
}
