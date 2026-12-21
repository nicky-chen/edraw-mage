//! 二维码命令：`qrcode_encode` 把一段文字编成模块矩阵（纯计算，不动文档、不碰库）。
//!
//! 矩阵交给前端画成 SVG，再经 `image_insert` 当一张图片插进页面；这里只负责编码。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::engine::qrcode::{self, QrCode, QrLevel};
use crate::error::AppResult;

/// `qrcode_encode` 入参。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/QrCodeRequest.ts")]
pub struct QrCodeRequest {
    /// 要编进二维码的文字（按 UTF-8 字节编，Byte 模式）。
    pub text: String,
    #[serde(default)]
    #[ts(optional)]
    pub level: Option<QrLevel>,
}

/// 编码结果：行优先的模块矩阵（`modules[row * size + col]`，`true` 是深色模块）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/QrCodeDto.ts")]
pub struct QrCodeDto {
    pub size: u32,
    pub modules: Vec<bool>,
}

impl From<QrCode> for QrCodeDto {
    fn from(code: QrCode) -> Self {
        Self {
            size: code.size,
            modules: code.modules,
        }
    }
}

/// 编码：不依赖引擎状态，桌面端与联调桥共用。
pub fn handle_qrcode_encode(req: QrCodeRequest) -> AppResult<QrCodeDto> {
    Ok(qrcode::encode_level(&req.text, req.level.unwrap_or_default())?.into())
}

#[tauri::command]
pub fn qrcode_encode(req: QrCodeRequest) -> AppResult<QrCodeDto> {
    handle_qrcode_encode(req)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_text_into_a_square_matrix() {
        let code = handle_qrcode_encode(QrCodeRequest {
            level: None,
            text: "https://example.com/".to_string(),
        })
        .expect("编码");
        assert_eq!(code.size, 25);
        assert_eq!(code.modules.len(), 625);
        assert!(code.modules.iter().any(|&dark| dark));
        assert!(code.modules.iter().any(|&dark| !dark));
    }

    #[test]
    fn rejects_empty_and_oversized_text() {
        let empty = handle_qrcode_encode(QrCodeRequest {
            level: None,
            text: String::new(),
        })
        .expect_err("空文本");
        assert_eq!(empty.code(), "invalid_input");
        let oversized = handle_qrcode_encode(QrCodeRequest {
            level: None,
            text: "A".repeat(2332),
        })
        .expect_err("超长");
        assert_eq!(oversized.code(), "invalid_input");
        assert!(oversized.to_string().contains("最多"), "{oversized}");
    }
}
