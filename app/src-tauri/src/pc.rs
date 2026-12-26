//! 遊ぶのに足りる性能のPCかを調べる。

use crate::config;
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};

/// 専用のGPUメモリの大きさ。いくつもあれば、いちばん大きいもの。
/// CPU に内蔵の GPU は、メインメモリを借りるだけで遅いので、借りる分は数えない
fn gpu_memory() -> windows::core::Result<usize> {
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }?;
    let mut largest = 0;
    for i in 0.. {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(i) }) else {
            break;
        };
        largest = largest.max(unsafe { adapter.GetDesc1() }?.DedicatedVideoMemory);
    }
    Ok(largest)
}

fn describe(memory: usize) -> Option<String> {
    if memory >= config::GPU_MEMORY {
        return None;
    }
    let found = match memory >> 30 {
        0 => "このPCには、専用のGPUメモリがほとんどありません".into(),
        gb => format!("このPCのGPUメモリは約{gb}GBです"),
    };
    Some(format!(
        "{found}。このアプリは、16GBのGPUで確かめています。足りないPCでは、返事がとても遅いか、動かないことがあります。"
    ))
}

/// 性能が足りないかもしれなければ、その案内。調べられなければ、何も言わない
pub fn warning() -> Option<String> {
    gpu_memory().ok().and_then(describe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warns_only_when_the_gpu_memory_is_small() {
        // 16GBとして売られているGPUは、少し小さく見える
        assert_eq!(describe(16_206 << 20), None);
        assert!(describe(12 << 30).unwrap().contains("約12GB"));
        assert!(describe(128 << 20).unwrap().contains("ほとんどありません"));
    }

    #[test]
    fn reads_the_gpu_memory() {
        assert!(gpu_memory().is_ok());
    }
}
