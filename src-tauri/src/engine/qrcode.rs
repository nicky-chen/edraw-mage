//! QR Code Model 2，UTF-8 Byte 模式，版本 1–40，四级纠错。
//! 保留行优先矩阵，预览与插入共用一份编码结果。
//!
//! 算法按 ISO/IEC 18004 实现：数据编码（模式 / 长度 / 终止符 / 补位）→ Reed–Solomon 纠错
//! （GF(256)，本原多项式 0x11D）→ 按版本分块与交错 → 矩阵布局（定位 / 分隔 / 定时 / 校正图案、
//! 格式信息与版本信息的 BCH 码）→ 8 种掩码逐一打分取罚分最低的一种。

use crate::error::{AppError, AppResult};

/// 编码结果：`size × size` 个模块，行优先（`modules[row * size + col]`，`true` 是深色）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QrCode {
    pub size: u32,
    pub modules: Vec<bool>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/QrLevel.ts")]
pub enum QrLevel {
    L,
    #[default]
    M,
    Q,
    H,
}

// ISO/IEC 18004 的码字总数和各级纠错分块参数，以版本号为下标。
const TOTAL: [usize; 41] = [
    0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404, 466, 532, 581, 655, 733, 815, 901, 991,
    1085, 1156, 1258, 1364, 1474, 1588, 1706, 1828, 1921, 2051, 2185, 2323, 2465, 2611, 2761, 2876,
    3034, 3196, 3362, 3532, 3706,
];
const PARITY: [[usize; 41]; 4] = [
    [
        0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28,
        30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
    [
        0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28,
        28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
    ],
    [
        0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30,
        30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
    [
        0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24,
        30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    ],
];
const BLOCKS: [[usize; 41]; 4] = [
    [
        0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13,
        14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
    ],
    [
        0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21,
        23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
    ],
    [
        0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29,
        34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68,
    ],
    [
        0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32,
        35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81,
    ],
];

impl QrLevel {
    fn capacity(self, version: usize) -> usize {
        TOTAL[version] - PARITY[self as usize][version] * BLOCKS[self as usize][version]
    }
    fn format(self) -> u16 {
        match self {
            Self::L => 1,
            Self::M => 0,
            Self::Q => 3,
            Self::H => 2,
        }
    }
}

fn alignment(version: usize) -> Vec<usize> {
    if version == 1 {
        return vec![];
    }
    let count = version / 7 + 2;
    let last = module_count(version) - 7;
    // 除第一段外均为等长偶数间距。第 32 版按标准取 26。
    let step = if version == 32 {
        26
    } else {
        2 * (last - 6).div_ceil(2 * (count - 1))
    };
    let mut positions = vec![6];
    positions.extend((0..count - 1).rev().map(|index| last - step * index));
    positions
}

/// 格式信息 BCH 码的生成多项式（x^10 + x^8 + x^5 + x^4 + x^2 + x + 1）。
const FORMAT_GENERATOR: u16 = 0x537;
/// 格式信息的固定异或掩码（防止全零数据出全零格式串）。
const FORMAT_XOR: u16 = 0x5412;
/// 版本信息 BCH 码的生成多项式（x^12 + x^11 + x^10 + x^9 + x^8 + x^5 + x^2 + 1）。
const VERSION_GENERATOR: u16 = 0x1F25;

/// 把一段文字编成二维码模块矩阵（Byte 模式，UTF-8 字节，按指定纠错等级）。
pub fn encode_level(text: &str, level: QrLevel) -> AppResult<QrCode> {
    let bytes = text.as_bytes();
    if bytes.is_empty() {
        return Err(AppError::InvalidInput("二维码内容不能为空".to_string()));
    }
    let max_bytes = level.capacity(40) - 3;
    let version = (1..=40)
        .find(|&version| {
            bytes.len() <= level.capacity(version) - (4 + count_bits(version)).div_ceil(8)
        })
        .ok_or_else(|| {
            AppError::InvalidInput(format!(
                "二维码内容太长：最多 {max_bytes} 字节（当前 {} 字节）",
                bytes.len()
            ))
        })?;
    let data = data_codewords(version, bytes, level.capacity(version));
    let codewords = interleave(version, &data, level);
    let mut grid = Grid::new(module_count(version));
    draw_function_patterns(&mut grid, version);
    draw_codewords(&mut grid, &codewords);
    let modules = choose_mask(&grid, level);
    Ok(QrCode {
        size: grid.size as u32,
        modules,
    })
}

/// 版本 `version` 的边长（模块数）。
fn module_count(version: usize) -> usize {
    21 + 4 * (version - 1)
}

/// 字符计数指示符的位数：版本 1–9 是 8 位，10 以上是 16 位。
fn count_bits(version: usize) -> usize {
    if version <= 9 {
        8
    } else {
        16
    }
}

/// 数据码字：模式、长度、UTF-8 字节、终止符、补到整字节，再用 0xEC / 0x11 轮流补满。
fn data_codewords(version: usize, bytes: &[u8], count: usize) -> Vec<u8> {
    let capacity = count * 8;
    let mut bits: Vec<bool> = Vec::with_capacity(capacity);
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, bytes.len(), count_bits(version));
    for &byte in bytes {
        push_bits(&mut bits, byte as usize, 8);
    }
    // 终止符：最多 4 个零位（放得下的话）
    let terminator = (capacity - bits.len()).min(4);
    bits.extend(std::iter::repeat_n(false, terminator));
    // 补到整字节
    while !bits.len().is_multiple_of(8) {
        bits.push(false);
    }
    let mut codewords: Vec<u8> = bits
        .chunks(8)
        .map(|chunk| chunk.iter().fold(0u8, |byte, &bit| (byte << 1) | bit as u8))
        .collect();
    // 补位码字：0xEC、0x11 轮流
    let mut pad = [0xEC, 0x11].into_iter().cycle();
    while codewords.len() < count {
        codewords.push(pad.next().unwrap_or(0xEC));
    }
    codewords
}

/// 把 `value` 的低 `len` 位按高位在前追加到 `bits`。
fn push_bits(bits: &mut Vec<bool>, value: usize, len: usize) {
    for shift in (0..len).rev() {
        bits.push((value >> shift) & 1 == 1);
    }
}

/// GF(256) 的对数 / 指数表（本原多项式 0x11D）。
struct Galois {
    exp: [u8; 512],
    log: [u8; 256],
}

impl Galois {
    fn new() -> Self {
        let mut exp = [0u8; 512];
        let mut log = [0u8; 256];
        let mut value: u16 = 1;
        for (power, slot) in exp.iter_mut().enumerate().take(255) {
            *slot = value as u8;
            log[value as usize] = power as u8;
            value <<= 1;
            if value & 0x100 != 0 {
                value ^= 0x11D;
            }
        }
        for power in 255..512 {
            exp[power] = exp[power - 255];
        }
        Self { exp, log }
    }

    fn mul(&self, a: u8, b: u8) -> u8 {
        if a == 0 || b == 0 {
            0
        } else {
            let sum = self.log[a as usize] as usize + self.log[b as usize] as usize;
            self.exp[sum]
        }
    }

    /// 生成多项式 g(x) = (x − α^0)(x − α^1)…(x − α^(degree−1)) 的系数。
    /// 下标即 x 的幂次（低次在前），最高次系数恒为 1。
    fn generator(&self, degree: usize) -> Vec<u8> {
        let mut poly = vec![1u8];
        for power in 0..degree {
            let root = self.exp[power];
            let mut next = vec![0u8; poly.len() + 1];
            for (exponent, &coefficient) in poly.iter().enumerate() {
                next[exponent + 1] ^= coefficient;
                next[exponent] ^= self.mul(coefficient, root);
            }
            poly = next;
        }
        poly
    }
}

/// Reed–Solomon 纠错码字：把 `data` 当作多项式系数，除以生成多项式取余（`len` 个码字）。
fn rs_encode(gf: &Galois, data: &[u8], len: usize) -> Vec<u8> {
    // 生成多项式按高次在前做综合除法（首项恒为 1，不参与）
    let generator: Vec<u8> = gf.generator(len).into_iter().rev().collect();
    let mut remainder = vec![0u8; len];
    for &byte in data {
        let factor = byte ^ remainder[0];
        remainder.copy_within(1.., 0);
        remainder[len - 1] = 0;
        for (slot, &coefficient) in remainder.iter_mut().zip(&generator[1..]) {
            *slot ^= gf.mul(coefficient, factor);
        }
    }
    remainder
}

/// 按版本分块、算纠错码字，再交错排成一串（数据码字逐列交错，纠错码字同样）。
fn interleave(version: usize, data: &[u8], level: QrLevel) -> Vec<u8> {
    let count = BLOCKS[level as usize][version];
    let ec = PARITY[level as usize][version];
    let gf = Galois::new();
    let mut blocks: Vec<(&[u8], Vec<u8>)> = Vec::new();
    let mut offset = 0;
    // 短块在前，剩余码字每个分给一个长块。
    for index in 0..count {
        let len = data.len() / count + usize::from(index >= count - data.len() % count);
        let chunk = &data[offset..offset + len];
        offset += len;
        blocks.push((chunk, rs_encode(&gf, chunk, ec)));
    }
    let mut out = Vec::with_capacity(data.len() + blocks.len() * ec);
    let longest = blocks
        .iter()
        .map(|(chunk, _)| chunk.len())
        .max()
        .unwrap_or(0);
    for index in 0..longest {
        for (chunk, _) in &blocks {
            if let Some(&byte) = chunk.get(index) {
                out.push(byte);
            }
        }
    }
    for index in 0..ec {
        for (_, ec) in &blocks {
            out.push(ec[index]);
        }
    }
    out
}

/// 模块矩阵：`dark` 是颜色，`function` 标记功能图案（数据不往这些格子里放，也不参与掩码）。
struct Grid {
    size: usize,
    dark: Vec<bool>,
    function: Vec<bool>,
}

impl Grid {
    fn new(size: usize) -> Self {
        Self {
            size,
            dark: vec![false; size * size],
            function: vec![false; size * size],
        }
    }

    fn set_function(&mut self, row: usize, col: usize, dark: bool) {
        let index = row * self.size + col;
        self.dark[index] = dark;
        self.function[index] = true;
    }

    fn is_function(&self, row: usize, col: usize) -> bool {
        self.function[row * self.size + col]
    }
}

/// 全部功能图案：定时、定位（含分隔符）、校正、格式信息占位与版本信息（第 7 版起）。
fn draw_function_patterns(grid: &mut Grid, version: usize) {
    let size = grid.size;
    // 定时图案：第 6 行与第 6 列，深色格从下标 6 起每隔一个（定位图案随后覆盖两端）
    for index in 0..size {
        grid.set_function(6, index, index % 2 == 0);
        grid.set_function(index, 6, index % 2 == 0);
    }
    // 三个定位图案：左上、右上、左下
    draw_finder(grid, 0, 0);
    draw_finder(grid, 0, size - 7);
    draw_finder(grid, size - 7, 0);
    // 校正图案：坐标列表的两两组合，跳过压着定位图案的三个角
    let positions = alignment(version);
    let last = positions.len().saturating_sub(1);
    for (row_index, &row) in positions.iter().enumerate() {
        for (col_index, &col) in positions.iter().enumerate() {
            if (row_index == 0 && col_index == 0)
                || (row_index == 0 && col_index == last)
                || (row_index == last && col_index == 0)
            {
                continue;
            }
            draw_alignment(grid, row, col);
        }
    }
    // 格式信息先占位（选好掩码后重画），第 8 版起右侧那个常量暗模块一起标上
    draw_format(grid, 0, QrLevel::M);
    if version >= 7 {
        draw_version(grid, version);
    }
}

/// 7×7 定位图案（中心 3×3 深色、外环深色）与它四周一圈浅色分隔符。
fn draw_finder(grid: &mut Grid, row0: usize, col0: usize) {
    for dr in -1i32..=7 {
        for dc in -1i32..=7 {
            let row = row0 as i32 + dr;
            let col = col0 as i32 + dc;
            if row < 0 || col < 0 || row >= grid.size as i32 || col >= grid.size as i32 {
                continue;
            }
            let inside = (0..7).contains(&dr) && (0..7).contains(&dc);
            let dark = inside && (dr - 3).abs().max((dc - 3).abs()) != 2;
            grid.set_function(row as usize, col as usize, dark);
        }
    }
}

/// 5×5 校正图案：外圈深色、内圈浅色、中心深色。
fn draw_alignment(grid: &mut Grid, row0: usize, col0: usize) {
    for dr in -2i32..=2 {
        for dc in -2i32..=2 {
            let dark = dr.abs().max(dc.abs()) != 1;
            grid.set_function(
                (row0 as i32 + dr) as usize,
                (col0 as i32 + dc) as usize,
                dark,
            );
        }
    }
}

/// 格式信息（15 位 BCH 码，两份）。
fn draw_format(grid: &mut Grid, mask: u8, level: QrLevel) {
    let size = grid.size;
    let bits = format_bits(mask, level);
    let bit = |index: usize| (bits >> index) & 1 == 1;
    // 第一份：格子里紧贴左上角定位图案
    for index in 0..=5 {
        grid.set_function(index, 8, bit(index));
    }
    grid.set_function(7, 8, bit(6));
    grid.set_function(8, 8, bit(7));
    grid.set_function(8, 7, bit(8));
    for index in 9..15 {
        grid.set_function(8, 14 - index, bit(index));
    }
    // 第二份：右上角与左下角
    for index in 0..8 {
        grid.set_function(8, size - 1 - index, bit(index));
    }
    for index in 8..15 {
        grid.set_function(size - 15 + index, 8, bit(index));
    }
    // 第 8 版的固定暗模块
    grid.set_function(size - 8, 8, true);
}

/// 版本信息（18 位 BCH 码，两份）：第 7 版起才有。
fn draw_version(grid: &mut Grid, version: usize) {
    let size = grid.size;
    let rem = version_bits_remainder(version);
    let bits = ((version as u32) << 12) | rem;
    for index in 0..18 {
        let dark = (bits >> index) & 1 == 1;
        let offset = size - 11 + index % 3;
        let other = index / 3;
        grid.set_function(offset, other, dark);
        grid.set_function(other, offset, dark);
    }
}

/// 格式信息的 15 位码：2 位纠错等级 + 3 位掩码，BCH(15,5) 加固定异或掩码。
fn format_bits(mask: u8, level: QrLevel) -> u16 {
    let data = (level.format() << 3) | u16::from(mask);
    let mut rem = data;
    for _ in 0..10 {
        let shifted = rem << 1;
        rem = shifted
            ^ if rem & 0x200 != 0 {
                FORMAT_GENERATOR
            } else {
                0
            };
    }
    ((data << 10) | rem) ^ FORMAT_XOR
}

/// 版本信息的 12 位 BCH 余数（18 位码由 `版本号 << 12 | 余数` 组成）。
fn version_bits_remainder(version: usize) -> u32 {
    let mut rem = version as u32;
    for _ in 0..12 {
        let shifted = rem << 1;
        rem = shifted
            ^ if rem & 0x800 != 0 {
                VERSION_GENERATOR as u32
            } else {
                0
            };
    }
    rem
}

/// 按标准之字形（自右下角起，两列一组上下走）把码字填进非功能模块。
fn draw_codewords(grid: &mut Grid, codewords: &[u8]) {
    let size = grid.size;
    let total_bits = codewords.len() * 8;
    let mut bit_index = 0usize;
    let mut right = size as isize - 1;
    while right >= 1 {
        if right == 6 {
            right = 5;
        }
        for vertical in 0..size {
            for offset in 0..2 {
                let col = (right - offset) as usize;
                let upward = ((right + 1) & 2) == 0;
                let row = if upward {
                    size - 1 - vertical
                } else {
                    vertical
                };
                if grid.is_function(row, col) || bit_index >= total_bits {
                    continue;
                }
                let byte = codewords[bit_index / 8];
                let dark = (byte >> (7 - bit_index % 8)) & 1 == 1;
                grid.dark[row * size + col] = dark;
                bit_index += 1;
            }
        }
        right -= 2;
    }
}

/// 第 `mask` 种掩码在这个格子上翻不翻转（`row` / `col` 从 0 起）。
fn mask_bit(mask: u8, row: usize, col: usize) -> bool {
    match mask {
        0 => (row + col).is_multiple_of(2),
        1 => row.is_multiple_of(2),
        2 => col.is_multiple_of(3),
        3 => (row + col).is_multiple_of(3),
        4 => (row / 2 + col / 3).is_multiple_of(2),
        5 => (row * col) % 2 + (row * col) % 3 == 0,
        6 => ((row * col) % 2 + (row * col) % 3).is_multiple_of(2),
        _ => ((row + col) % 2 + (row * col) % 3).is_multiple_of(2),
    }
}

/// 逐种掩码试一遍，取罚分最低的那一种（同分取下标小的），返回打好掩码、写好格式信息的矩阵。
fn choose_mask(grid: &Grid, level: QrLevel) -> Vec<bool> {
    let mut best: Option<(i32, Vec<bool>)> = None;
    for mask in 0..8u8 {
        let mut candidate = grid.dark.clone();
        for row in 0..grid.size {
            for col in 0..grid.size {
                let index = row * grid.size + col;
                if !grid.function[index] && mask_bit(mask, row, col) {
                    candidate[index] = !candidate[index];
                }
            }
        }
        // 格式信息跟着掩码走：临时复制一份矩阵把格式位写上去
        let mut full = Grid {
            size: grid.size,
            dark: candidate,
            function: grid.function.clone(),
        };
        draw_format(&mut full, mask, level);
        let score = penalty(&full.dark, full.size);
        if best
            .as_ref()
            .is_none_or(|(best_score, _)| score < *best_score)
        {
            best = Some((score, full.dark));
        }
    }
    best.map(|(_, modules)| modules).unwrap_or_default()
}

/// 掩码罚分（ISO/IEC 18004 7.8.3.1）：N1 连续同色、N2 同色块、N3 类定位图案、N4 深浅失衡。
fn penalty(modules: &[bool], size: usize) -> i32 {
    let (n1, n2, n3, n4) = penalty_parts(modules, size);
    n1 + n2 + n3 + n4
}

/// 罚分的四项分量（N1, N2, N3, N4）：分开返回便于单测逐项核对。
fn penalty_parts(modules: &[bool], size: usize) -> (i32, i32, i32, i32) {
    let dark = |row: usize, col: usize| modules[row * size + col];
    let mut n1 = 0;

    // N1：行 / 列里 5 个及以上连续同色，每段 3 + (长度 − 5)
    for line in 0..size {
        for horizontal in [true, false] {
            let mut run = 0usize;
            let mut previous = None;
            for step in 0..size {
                let value = if horizontal {
                    dark(line, step)
                } else {
                    dark(step, line)
                };
                if previous == Some(value) {
                    run += 1;
                } else {
                    if run >= 5 {
                        n1 += run as i32 - 2;
                    }
                    run = 1;
                    previous = Some(value);
                }
            }
            if run >= 5 {
                n1 += run as i32 - 2;
            }
        }
    }

    // N2：2×2 同色块，每块 3
    let mut n2 = 0;
    for row in 1..size {
        for col in 1..size {
            let value = dark(row, col);
            if value == dark(row - 1, col)
                && value == dark(row, col - 1)
                && value == dark(row - 1, col - 1)
            {
                n2 += 3;
            }
        }
    }

    // N3：行 / 列里的 1:1:3:1:1 图案（深 浅 深深深 浅 深），一侧有 4 个及以上浅色
    let mut n3 = 0;
    const PATTERN: [bool; 7] = [true, false, true, true, true, false, true];
    for line in 0..size {
        for horizontal in [true, false] {
            let cells = |index: usize| {
                if horizontal {
                    dark(line, index)
                } else {
                    dark(index, line)
                }
            };
            let is_pattern =
                |start: usize| (0..7).all(|offset| cells(start + offset) == PATTERN[offset]);
            let light = |start: usize, end: usize| (start..end).all(|index| !cells(index));
            let mut at = 0;
            while at + 7 <= size {
                if is_pattern(at) {
                    // 越出边界的部分算浅色（与 ISO 的「4 个浅色」一致）
                    let before = at == 0 || light(at.saturating_sub(4), at);
                    let after = at + 7 == size || light(at + 7, (at + 11).min(size));
                    if before || after {
                        n3 += 40;
                        at += 7;
                        continue;
                    }
                    at += 4;
                } else {
                    at += 1;
                }
            }
        }
    }

    // N4：深色比例每偏离 50% 满 5% 记 10 分
    let total = (size * size) as i32;
    let dark_count = modules.iter().filter(|&&value| value).count() as i32;
    let deviation = (dark_count * 100 - total * 50).abs();
    let n4 = deviation / (5 * total) * 10;

    (n1, n2, n3, n4)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 把参考实现给出的矩阵（每行一串 0 / 1）展开成按行对比的样子。
    fn encode(text: &str) -> AppResult<QrCode> {
        encode_level(text, QrLevel::M)
    }

    #[test]
    fn all_versions_reserve_the_exact_number_of_codewords() {
        for (version, &total) in TOTAL.iter().enumerate().skip(1) {
            let mut grid = Grid::new(module_count(version));
            draw_function_patterns(&mut grid, version);
            assert_eq!(
                grid.function.iter().filter(|&&x| !x).count() / 8,
                total,
                "v{version}"
            );
        }
    }
    #[test]
    fn levels_have_distinct_capacities_and_format_bits() {
        use QrLevel::*;
        for (level, first, last, bits) in [
            (L, 17, 2953, 0x77c4),
            (M, 14, 2331, 0x5412),
            (Q, 11, 1663, 0x355f),
            (H, 7, 1273, 0x1689),
        ] {
            assert_eq!(format_bits(0, level), bits);
            for (n, width) in [(first, 21), (first + 1, 25), (last, 177)] {
                assert_eq!(encode_level(&"x".repeat(n), level).unwrap().size, width);
            }
            assert!(encode_level(&"x".repeat(last + 1), level).is_err());
        }
    }
    fn rows_of(code: &QrCode) -> Vec<String> {
        let size = code.size as usize;
        (0..size)
            .map(|row| {
                (0..size)
                    .map(|col| {
                        if code.modules[row * size + col] {
                            '1'
                        } else {
                            '0'
                        }
                    })
                    .collect()
            })
            .collect()
    }

    /// 与参考矩阵逐行比对：失败时指出第几行、两边的整行内容。
    fn assert_matrix(code: &QrCode, expected: &[&str]) {
        let actual = rows_of(code);
        assert_eq!(actual.len(), expected.len(), "矩阵尺寸");
        for (index, (got, want)) in actual.iter().zip(expected).enumerate() {
            assert_eq!(got, want, "第 {index} 行");
        }
    }

    #[test]
    fn size_follows_the_smallest_fitting_version() {
        // 14 字节是第 1 版 M 级的上限，15 字节进第 2 版；213 字节刚好第 10 版
        for (len, size) in [
            (1, 21),
            (14, 21),
            (15, 25),
            (62, 33),
            (122, 45),
            (152, 49),
            (213, 57),
        ] {
            let code = encode(&"A".repeat(len)).expect("编码");
            assert_eq!(code.size, size, "{len} 字节");
            assert_eq!(code.modules.len(), (size * size) as usize);
            assert!(code.modules.iter().filter(|&&dark| dark).count() > 0);
        }
        assert_eq!(module_count(1), 21);
        assert_eq!(module_count(10), 57);
    }

    #[test]
    fn finder_separator_and_timing_patterns_are_in_place() {
        // 各种尺寸都查一遍：定位图案与分隔符、定时图案只属于功能图案，不受掩码影响
        for len in [1, 15, 62, 122, 213] {
            let code = encode(&"A".repeat(len)).expect("编码");
            let size = code.size as usize;
            let dark = |row: usize, col: usize| code.modules[row * size + col];
            for &(row0, col0) in &[(0, 0), (0, size - 7), (size - 7, 0)] {
                for dr in 0..7 {
                    for dc in 0..7 {
                        let expected = (dr as i32 - 3).abs().max((dc as i32 - 3).abs()) != 2;
                        assert_eq!(
                            dark(row0 + dr, col0 + dc),
                            expected,
                            "{size}×{size} 定位图案 ({}, {}) 内的 ({dr}, {dc})",
                            row0,
                            col0
                        );
                    }
                }
                // 分隔符：紧贴定位图案的一圈都是浅色
                for step in 0..8i32 {
                    for &(dr, dc) in &[(-1i32, step), (7, step)] {
                        let row = row0 as i32 + dr;
                        let col = col0 as i32 + dc;
                        if (0..size as i32).contains(&row) && (0..size as i32).contains(&col) {
                            assert!(!dark(row as usize, col as usize), "{size}×{size} 分隔符");
                        }
                    }
                    for &(dr, dc) in &[(step, -1i32), (step, 7)] {
                        let row = row0 as i32 + dr;
                        let col = col0 as i32 + dc;
                        if (0..size as i32).contains(&row) && (0..size as i32).contains(&col) {
                            assert!(!dark(row as usize, col as usize), "{size}×{size} 分隔符");
                        }
                    }
                }
            }
            // 定时图案：第 6 行 / 第 6 列的两段（定位图案之间）深浅交替，下标为偶数的格子是深色
            for index in 8..size - 8 {
                assert_eq!(dark(6, index), index % 2 == 0, "{size}×{size} 行定时");
                assert_eq!(dark(index, 6), index % 2 == 0, "{size}×{size} 列定时");
            }
        }
    }

    #[test]
    fn reed_solomon_generator_and_codewords_match_the_published_tables() {
        let gf = Galois::new();
        // 10 个纠错码字的生成多项式（α 指数形式的公开表）：x^10 + …，低次在前
        let generator = gf.generator(10);
        assert_eq!(
            generator,
            vec![193, 157, 113, 95, 94, 199, 111, 159, 194, 216, 1]
        );
        // 单个数据码字 0x01 的余数就是生成多项式去掉最高次：与公开表逐个对上
        assert_eq!(
            rs_encode(&gf, &[1], 10),
            vec![216, 194, 159, 111, 199, 94, 95, 113, 157, 193]
        );
        // 全零数据的余数全零
        assert_eq!(rs_encode(&gf, &[0, 0, 0], 10), vec![0; 10]);
        // 余数满足「拼上纠错码字后整串在 α^0…α^9 处为 0」：直接验根
        let data = [32u8, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236];
        let parity = rs_encode(&gf, &data, 13);
        let mut full: Vec<u8> = data.to_vec();
        full.extend_from_slice(&parity);
        for power in 0..13 {
            let mut value = 0u8;
            for &byte in &full {
                value = gf.mul(value, gf.exp[power]) ^ byte;
            }
            assert_eq!(value, 0, "α^{power} 处不为 0");
        }
    }

    #[test]
    fn format_and_version_information_match_the_known_codes() {
        // 公开的格式信息表：M 级、掩码 0 / 1 的 15 位码
        assert_eq!(format_bits(0, QrLevel::M), 0b101010000010010);
        assert_eq!(format_bits(1, QrLevel::M), 0b101000100100101);
        // 公开的版本信息表：第 7–10 版的 18 位码
        for (version, expected) in [
            (7usize, 0b000111110010010100u32),
            (8, 0b001000010110111100),
            (9, 0b001001101010011001),
            (10, 0b001010010011010011),
        ] {
            let bits = ((version as u32) << 12) | version_bits_remainder(version);
            assert_eq!(bits, expected, "第 {version} 版版本信息");
        }
    }

    #[test]
    fn penalty_counts_runs_blocks_imbalance_and_finder_like_patterns() {
        // 4×4 全浅色：没有连续段（每行 4 个）、9 个 2×2 同色块各 3 分、深色比例 0% 偏离 50% 记 100
        let light = vec![false; 16];
        assert_eq!(penalty_parts(&light, 4), (0, 9 * 3, 0, 100));
        assert_eq!(penalty(&light, 4), 9 * 3 + 100);
        // 6×6 棋盘格：没有连续段、没有同色块，深浅各半，四项都是 0
        let checker: Vec<bool> = (0..36)
            .map(|index| (index % 6 + index / 6) % 2 == 0)
            .collect();
        assert_eq!(penalty_parts(&checker, 6), (0, 0, 0, 0));
        // 一行 5 个深色（其余浅色）：行上一段 5 深记 3；5 列各有一段 5 浅记 15、第 6 列 6 浅记 4；
        // 其余 5 行各 6 浅记 20；2×2 同色块 20 个记 60；深色 5/36 偏离 50% 约 36% 记 70
        let mut row_of_five = vec![false; 36];
        row_of_five[..5].fill(true);
        assert_eq!(penalty_parts(&row_of_five, 6), (42, 60, 0, 70));
        // 类定位图案（第 0 行 1011101，两侧是整行浅色）：N3 记 40；列上没有 7 个格子，不记
        let mut finder_like = vec![false; 49];
        for (col, &dark) in [true, false, true, true, true, false, true]
            .iter()
            .enumerate()
        {
            finder_like[col] = dark;
        }
        assert_eq!(penalty_parts(&finder_like, 7), (60, 90, 40, 70));
    }

    #[test]
    fn empty_and_oversized_text_are_invalid_input() {
        let empty = encode("").expect_err("空文本");
        assert_eq!(empty.code(), "invalid_input");
        let too_long = encode(&"A".repeat(2332)).expect_err("超长");
        assert_eq!(too_long.code(), "invalid_input");
        // 多字节文本按 UTF-8 字节算容量：778 个汉字是 2334 字节，超过 M 级上限
        let cjk = "二".repeat(778);
        assert!(encode(&cjk).is_err());
    }

    // ---- 已知向量：与独立实现（segno，MIT 许可）生成的矩阵逐模块比对 ----
    // 生成条件：Model 2、Byte 模式、纠错等级 M、不提升纠错等级。segno 的写位流在「终止符刚好落在
    // 字节边界」时会多补整整一个字节（`8 - len % 8` 没取模），与 ISO 18004 7.4.10 不符，
    // 生成时先把这一步按标准修正。掩码是强制指定的：本实现的罚分把格式信息一起算进去
    // （与常见的 zxing / qrcodegen 一致），segno 的自动选优不含格式信息，个别小符号的选优会不同。

    #[test]
    fn matches_the_reference_matrix_for_hello_world() {
        let code = encode("HELLO WORLD").expect("编码");
        let expected = &[
            "111111101000101111111",
            "100000101000101000001",
            "101110100000001011101",
            "101110101010101011101",
            "101110100111001011101",
            "100000100011101000001",
            "111111101010101111111",
            "000000001111100000000",
            "101101110101101001011",
            "011000010111111101100",
            "000001111101010100011",
            "101011011001000101010",
            "100010110110110000101",
            "000000001011001100101",
            "111111101011111110000",
            "100000101110010101111",
            "101110100100101001000",
            "101110101110001001110",
            "101110101100100100100",
            "100000100111011110001",
            "111111101101010100000",
        ];
        assert_matrix(&code, expected);
    }

    #[test]
    fn matches_the_reference_matrix_for_utf8_text() {
        let code = encode("二维码测试：中文 UTF-8 内容").expect("编码");
        assert_eq!(code.size, 29);
        let expected = &[
            "11111110001011011000101111111",
            "10000010110101000010001000001",
            "10111010010010010111001011101",
            "10111010000011000101001011101",
            "10111010110001111011001011101",
            "10000010011100101010101000001",
            "11111110101010101010101111111",
            "00000000010010011111100000000",
            "10101010010010001111100010010",
            "11010100110111001100011010011",
            "01001010001100110011100101010",
            "00100001101101111101010111110",
            "00110010110000101001000011010",
            "01010101010000110110011111110",
            "11111010001101011001110111000",
            "00001100100010001111101001111",
            "01000110000100001000100101000",
            "01001000111011010110100110001",
            "10111011000110110001111000100",
            "01111001001101111100000000110",
            "10001011011010101001111110011",
            "00000000111100101100100010011",
            "11111110001101011100101011010",
            "10000010001100010101100011100",
            "10111010110010001111111110011",
            "10111010010110000001001111011",
            "10111010100011001001000100101",
            "10000010011001110110101001110",
            "11111110100101110110010010111",
        ];
        assert_matrix(&code, expected);
    }

    #[test]
    fn matches_the_reference_matrix_at_version_seven() {
        // 122 字节：第 7 版（45×45，带版本信息与多块交错）
        let code = encode(&"A".repeat(122)).expect("编码");
        assert_eq!(code.size, 45);
        let expected = &[
            "111111101010001110110100110001110100101111111",
            "100000101110000101011100001001001101001000001",
            "101110100111110101010111010010010001001011101",
            "101110101110001011100100110001110001101011101",
            "101110100110010001011111111100011011101011101",
            "100000100001011010011000110010010000001000001",
            "111111101010101010101010101010101010101111111",
            "000000001000101000011000101001001001000000000",
            "101101110101011101011111100111000110001001011",
            "100100000101011100100100110001110001110000100",
            "000111110011100001001100001001001000001000011",
            "100001000001110011000111010010010010010011000",
            "100011100010001001110100110001110000110000100",
            "001001001001110101001001011100011100011101001",
            "111110101100001000010111010010010011010011000",
            "010100000100101101110001100100100100100101110",
            "001010100101111000011001011100011101011101001",
            "100010011000100010010010000111000111000110010",
            "011001110010110000100001100100100101100101110",
            "110111011001010000011100001001001001001000011",
            "111011111111101001001111100111000110111110010",
            "110110001110110000101000110001110000100010100",
            "101110101110111111001010101001001000101010011",
            "011110001101011101011000110010010010100011000",
            "001111111011011110101111110001110001111110100",
            "111010000111111101000001011100011101011101001",
            "110101101010100101011010010010010010000111000",
            "101001001010101010000001100100100100000101101",
            "101111110101010111101100011100011101101001000",
            "101001000000000010011010000111000110000110010",
            "100011111111111000001100100100100100110001110",
            "110000001000000010001100001001001001101000011",
            "110101101010011011110111000111000110110010010",
            "001011010000111100001100110001110000110000100",
            "000010110010010011100001001001001001011100011",
            "011110010011000001010111010010010010110011000",
            "100110111101001011001111110001110000111110100",
            "000000001101100011101000111100011100100011001",
            "111111101101110000011010110010010010101011000",
            "100000101001001000111000100100100100100011110",
            "101110100100000110001111111100011101111111001",
            "101110101010011001000111000111000110010010001",
            "101110101111100110000100100100100101110001110",
            "100000100111000101001001001001001000011100001",
            "111111101100111001000111000111000110010010000",
        ];
        assert_matrix(&code, expected);
    }

    #[test]
    fn matches_the_reference_matrix_at_version_eight() {
        // 152 字节：第 8 版（49×49，两种块长交错）
        let code = encode(&"A".repeat(152)).expect("编码");
        assert_eq!(code.size, 49);
        let expected = &[
            "1111111010000010000100011100011100011000101111111",
            "1000001010101101111100010010010010010111101000001",
            "1011101000011101110000100100100100100101101011101",
            "1011101011010000101000011100011100011101001011101",
            "1011101000000010110010111111000111000000001011101",
            "1000001000100110100001100010100100100110001000001",
            "1111111010101010101010101010101010101010101111111",
            "0000000010100001000010100010010010010010000000000",
            "1011011100110100111100111111110001110000101001011",
            "0010010111100110111101011100011100011100011101001",
            "0001111011000101100111010010010010010011010011000",
            "0111110101110110001101100100100100100100100101110",
            "0001011110001111111001011100011100011101011101001",
            "1000010100100101010110000111000111000111000110010",
            "1000001000110000000001100100100100100101100101110",
            "0000100011000000111000001001001001001001001000011",
            "1010101110101111111010000111000111000110000110010",
            "0111100011110110000000110001110001110001110000100",
            "1100101000001010010100001001001001001000001000011",
            "0101010011101110001011010010010010010010010011000",
            "0000111010101111011100110001110001110000110000100",
            "1110110111001010010101011100011100011100011101001",
            "1101111111101001100110111110010010010011111111000",
            "0100100010000011010101100010100100100100100011110",
            "0110101011100100000001101010011100011101101011001",
            "0111100011010001010111100011000111000110100010010",
            "1000111110100001101000111110100100100100111111110",
            "0001000000011111000001001001001001001001101000011",
            "0011111110100000101010010011000111000110110010010",
            "1100110110111101001000010001110001110000110000100",
            "0101001001000110110101111101001001001001011100011",
            "1100100110010010110010010010010010010010110011010",
            "0010101111001111101100100101110001110000000100101",
            "1010010010000001010101111100011100011101011101001",
            "0001011111010001110110100110010010010010000111000",
            "0111010111100101000100100100100100100100000101110",
            "1100101001001001011001001000011100011101101001001",
            "1100100101100010100110100111000111000110000110010",
            "0100011101110110110000010000100100100100110001110",
            "0111000101000011100001001001001001001001101000011",
            "1110001111010000110010111111000111000110111110010",
            "0000000011010100111000100011110001110001100010100",
            "1111111010010010111100101011001001001001101010011",
            "1000001011010001000010100010010010010010100011000",
            "1011101001100101010101111111110001110000111110100",
            "1011101011110101111101001000011100011101001001011",
            "1011101011000001010110000110010010010011000111011",
            "1000001001001011000101110000100100100101110001100",
            "1111111011100010110000001000011100011101001001011",
        ];
        assert_matrix(&code, expected);
    }

    #[test]
    fn matches_the_reference_matrix_at_version_ten() {
        // 213 字节：第 10 版（57×57，数据码字 216 个、五块交错）
        let code = encode(&"A".repeat(213)).expect("编码");
        assert_eq!(code.size, 57);
        let expected = &[
            "111111101001001111011101110001110001110001110111001111111",
            "100000101111101010100000001001001001001001001101001000001",
            "101110100010111011111110010010010010010010010011001011101",
            "101110101010101110111000110001110001110001110001001011101",
            "101110100001100011100000001111111100011100011001001011101",
            "100000100101111001100011001000110010010010010010001000001",
            "111111101010101010101010101010101010101010101010101111111",
            "000000001000000001100101001000101001001001001001000000000",
            "101101110101011000101110011111100111000111000110001001011",
            "010111000100010011001101100001110001110001110001110000100",
            "011000110110110010111000011001001001001001001000001000011",
            "111001011011100000111110000010010010010010010010010011000",
            "011001111011111110011100100001110001110001110000110000100",
            "110011001001101100100000001100011100011100011100011101001",
            "001100101101101101100111000010010010010010010011010011000",
            "000110001001000100001010110100100100100100100100100101110",
            "111011110100010101101011001100011100011100011101011101011",
            "100010010000111101111011010111000111000111000111000110010",
            "110110111111011101010111110100100100100100100101100101110",
            "100010001110101100001101011001001001001001001001001000011",
            "100010110010101111100100010111000111000111000110000110010",
            "010110000110001011001111100001110001110001110001110000100",
            "111000101000010001111010011001001001001001001000001000011",
            "111001010000110110011110000010010010010010010010010011000",
            "100100111011011000110010100001110001110001110000110000100",
            "011011000000100111110010001100011100011100011100011101001",
            "110011111011000011100001011111110010010010010011111111000",
            "011110001110110000011000111000100100100100100100100011110",
            "110010101111111000111111001010111100011100011101101011001",
            "100010001011000010101001001000100111000111000110100010010",
            "001011111100101001010001101111100100100100100100111111110",
            "000100010011000111110101001001001001001001001001101000011",
            "001001110100100111100010010010000111000111000110110010010",
            "000000010101100000011111101001110001110001110000110000110",
            "101011111001011010111110000100001001001001001001011100010",
            "010011010100000100101010010010010010010010010010110011010",
            "110110100010001101001010100100110001110001110000000100100",
            "101100011110011101100000000100011100011100011101011101001",
            "110110100110000000110011011111010010010010010010000111000",
            "100100000100110100011110100100100100100100100100000101110",
            "011001101001100001101011001001011100011100011101101001001",
            "110110000000000111011111011111000111000111000110000110010",
            "100011110101110110100101101001100100100100100100110001110",
            "011011001011111001001011001001001001001001001001101000011",
            "100010100000111010111000010010000111000111000110110010010",
            "010001000110110000100001101001110001110001110000110000100",
            "101001101000000010010000000100001001001001001001011100011",
            "111110000000000010011000010010010010010010010010110011000",
            "000000110111100111101110101111110001110001110000111110100",
            "000000001010010011001100001000111100011100011100100011001",
            "111111101011001111001011001010110010010010010010101011000",
            "100000101111111100101110101000100100100100100100100011110",
            "101110100010001000000101011111111100011100011101111111001",
            "101110101001001000010111010010000111000111000110010010010",
            "101110101011110111111001100001100100100100100101110001100",
            "100000100100011101000011011100001001001001001000011100001",
            "111111101001000011000100000010000111000111000110010010000",
        ];
        assert_matrix(&code, expected);
    }
}
