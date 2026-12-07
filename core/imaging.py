# -*- coding: utf-8 -*-
"""图集切块、贴回、alpha 合成等像素操作。"""
from __future__ import annotations

from typing import Tuple

import numpy as np
from PIL import Image, ImageChops

from .atlas_io import Region

# 旋转取回方向：TexturePacker 存储时旋转，取回需反向。
# 若发现切块方向不对，把 _UNROTATE / _ROTATE 对调即可。
_UNROTATE = Image.ROTATE_270   # 顺时针 90，用于把存储图转正
_ROTATE = Image.ROTATE_90      # 逆时针 90，用于把正图转回存储方向


def load_rgba(path: str) -> Image.Image:
    img = Image.open(path)
    img.load()
    if img.mode != "RGBA":
        img = img.convert("RGBA")
    return img


def crop_region(page: Image.Image, region: Region, pad: int = 0) -> Tuple[Image.Image, Tuple[int, int, int, int]]:
    """按 atlas 坐标裁出一块，返回（正向图，裁剪框）。

    裁剪框是在 page 上的实际像素范围，贴回时用同一个框。
    """
    x, y = region.xy
    sw, sh = region.storage_size
    if sw <= 0 or sh <= 0:
        raise ValueError(f"region {region.name} 尺寸非法: {region.size}")

    left = max(0, x - pad)
    top = max(0, y - pad)
    right = min(page.width, x + sw + pad)
    bottom = min(page.height, y + sh + pad)
    box = (left, top, right, bottom)

    tile = page.crop(box)
    if region.rotated:
        tile = tile.transpose(_UNROTATE)
        # 转正后可能因 padding 变得不是标准尺寸，统一缩放回目标尺寸
        target = (region.size[0] + (right - left - sw), region.size[1] + (bottom - top - sh))
        if tile.size != target:
            tile = tile.resize(target, Image.LANCZOS)
    return tile, box


def paste_region(canvas: Image.Image, tile: Image.Image, box: Tuple[int, int, int, int], region: Region) -> None:
    """把处理好的块贴回画布同一个框。"""
    w = box[2] - box[0]
    h = box[3] - box[1]
    if tile.size != (w, h):
        tile = tile.resize((w, h), Image.LANCZOS)
    if region.rotated:
        tile = tile.transpose(_ROTATE)
        tile = tile.resize((w, h), Image.LANCZOS)
    canvas.paste(tile, (box[0], box[1]))


def pad_to_square(img: Image.Image) -> Tuple[Image.Image, Tuple[int, int]]:
    """补成正方形并返回（方图，原图左上角在方图中的偏移）。"""
    w, h = img.size
    side = max(w, h)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    ox, oy = (side - w) // 2, (side - h) // 2
    canvas.paste(img, (ox, oy))
    return canvas, (ox, oy)


def crop_from_square(square: Image.Image, size: Tuple[int, int], offset: Tuple[int, int]) -> Image.Image:
    w, h = size
    ox, oy = offset
    return square.crop((ox, oy, ox + w, oy + h))


def _bbox(mask):
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _fill_transparent_rgb(arr):
    """把全透明像素的 RGB 填成最近的不透明颜色，避免缩放时黑底渗出。"""
    from scipy.ndimage import distance_transform_edt

    alpha = arr[..., 3]
    core = alpha >= 250
    if core.any():
        nearest = distance_transform_edt(~core, return_distances=False, return_indices=True)
        core_rgb = arr[..., :3][tuple(nearest)]
        transparent = alpha == 0
        arr[transparent, :3] = core_rgb[transparent]
    return arr


def _recolor_dark_edge(arr, original=None, edge_radius: int = 14,
                       preserve_radius: int = 24, min_area: int = 5000):
    """清理模型贴边生成的黑色晕边，但保留原图本身的外轮廓描边。

    只处理靠近 alpha 外边界的一圈，不再把部件内部的黑色瞳孔/花纹当成
    黑边洗掉。传入 original 时，原图外轮廓附近本来就是深色的像素会
    按原图恢复，所以“外围的边”不会被换色。
    """
    from scipy.ndimage import distance_transform_edt

    alpha = arr[..., 3]
    if int((alpha > 0).sum()) < min_area:
        return arr
    h, w = alpha.shape
    inside = alpha > 0
    if not inside.any():
        return arr
    edge_dist = distance_transform_edt(inside)
    edge_band = inside & (edge_dist <= edge_radius)

    preserve = None
    if original is not None:
        if original.size != (w, h):
            original = original.resize((w, h), Image.LANCZOS)
        org = np.asarray(original.convert("RGBA"))
        orgb = org[..., :3]
        oa = org[..., 3]
        o_inside = oa > 0
        if o_inside.any():
            o_dist = distance_transform_edt(o_inside)
            # 原图外轮廓的深色描边 + 最外圈的半透明抗锯齿像素：保持原样。
            preserve = o_inside & (o_dist <= preserve_radius) & (
                (orgb.max(axis=2) < 90) | (oa < 250)
            )
            if not preserve.any():
                preserve = None

    rgb = arr[..., :3]
    if not edge_band.any():
        return arr
    core = (alpha >= 250) & (rgb.max(axis=2) >= 60) & (rgb.max(axis=2) < 235)
    if not core.any():
        return arr

    dist, nearest = distance_transform_edt(~core, return_distances=True, return_indices=True)
    core_rgb = rgb[tuple(nearest)]
    dark = edge_band & (alpha > 0) & (rgb.max(axis=2) < 55) & (dist <= 20)
    if preserve is not None:
        dark &= ~preserve
    if dark.any():
        rgb[dark] = core_rgb[dark]
    if preserve is not None:
        # 最后再贴回原描边，避免它被上面的清黑边或锁色改掉。
        rgb[preserve] = orgb[preserve]
    return arr


def apply_original_alpha(new_img: Image.Image, original: Image.Image) -> Image.Image:
    """用原图 alpha 约束新图，并把边缘从生成图的底色里解出来。

    ComfyUI 的透明区现在铺纯黑；万一模型仍然把背景画成别的颜色，
    这里会从原图 alpha=0 的区域估计实际底色，再对半透明边缘做一次
    unpremultiply：F = (C - (1-a)*B) / a。这样既不会留下灰边，
    也不会把黑底当成物体颜色。

    如果模型把物体画小了，黑底会留在原 alpha 的不透明区域里，
    形成一圈黑色填充。这里会检测与外部透明区连通的黑色区域并清掉；
    清掉比例较大时，再把剩余前景按原 alpha 的可见包围盒缩放回去。
    """
    if new_img.mode != "RGBA":
        new_img = new_img.convert("RGBA")
    orig_a = original.getchannel("A")
    if orig_a.size != new_img.size:
        orig_a = orig_a.resize(new_img.size, Image.LANCZOS)

    try:
        import numpy as np
        from scipy.ndimage import binary_dilation, binary_erosion, distance_transform_edt, label

        arr = np.asarray(new_img.convert("RGBA")).copy()
        alpha = np.asarray(orig_a)
        a = alpha.astype(np.float32) / 255.0
        rgb = arr[..., :3].astype(np.float32)

        # 从原图透明区估计模型实际使用的底色（黑底时应接近 0）
        transparent = alpha == 0
        if transparent.any():
            bg = np.median(rgb[transparent], axis=0)
        else:
            bg = np.zeros(3, dtype=np.float32)

        core = alpha >= 250
        if core.any():
            nearest = distance_transform_edt(~core, return_distances=False, return_indices=True)
            core_rgb = rgb[tuple(nearest)]
        else:
            core_rgb = np.broadcast_to(bg, rgb.shape)

        # 半透明边缘：去掉底色贡献，恢复前景色
        edge = (a > 0.04) & (a < 0.995)
        if edge.any():
            fg = (rgb - (1.0 - a)[..., None] * bg[None, None, :]) / np.maximum(a[..., None], 0.06)
            rgb[edge] = np.clip(fg[edge], 0, 255)

        # 极小 alpha / 全透明：用最近的不透明颜色填 RGB，避免缩放时黑边渗出
        low = a <= 0.04
        if low.any():
            rgb[low] = core_rgb[low]

        arr[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
        arr[..., 3] = alpha
        img = Image.fromarray(arr, "RGBA")

        # 黑底残留：只清理“和外部透明区连通”的黑色区域。
        # 内部黑色瞳孔/阴影与外部不连通，会保留。
        if bg.max() < 60 and (alpha > 0).any():
            dist_bg = np.sqrt(((rgb - bg[None, None, :]) ** 2).sum(axis=2))
            bg_like = (dist_bg < 26) & (alpha > 0)
            if bg_like.any():
                outside_d = binary_dilation(alpha == 0, iterations=1)
                lbl, nlab = label(bg_like, structure=np.ones((3, 3), np.uint8))
                remove = np.zeros_like(bg_like)
                thick_fill = False
                min_comp = max(160, int((alpha > 0).sum() * 0.008))
                for i in range(1, nlab + 1):
                    comp = lbl == i
                    if not (comp & outside_d).any():
                        continue
                    # 真正的黑底填充是一大片“厚”的连通区；正常描边只有
                    # 1–2px，腐蚀两轮就没了，不能当成填充删。
                    if int(comp.sum()) >= min_comp and binary_erosion(comp, iterations=2).any():
                        remove |= comp
                        thick_fill = True
                opaque_n = int((alpha > 0).sum())
                remove_n = int(remove.sum())
                ratio = remove_n / max(1, opaque_n)
                remain_n = opaque_n - remove_n
                # 眼睛这类小部件跳过；只有“物体明显画小”或“存在厚黑底”
                # 才处理，避免把正常黑色描边/黑色角色本体误删。
                orig_bbox0 = _bbox(alpha > 0)
                fg_bbox = _bbox((dist_bg >= 26) & (alpha > 0))
                shrink = False
                if orig_bbox0 and fg_bbox:
                    ow0 = orig_bbox0[2] - orig_bbox0[0]
                    oh0 = orig_bbox0[3] - orig_bbox0[1]
                    fw0 = fg_bbox[2] - fg_bbox[0]
                    fh0 = fg_bbox[3] - fg_bbox[1]
                    shrink = max(fw0 / max(1, ow0), fh0 / max(1, oh0)) < 0.94
                # 太少：多半只是原本的深色描边，不动；
                # 太多：可能是黑色角色本体，也不动；
                # 中间：模型把物体画小后留下的黑底，清掉并恢复原可见大小。
                if (shrink or thick_fill) and opaque_n >= 5000 and 0.04 <= ratio <= 0.65 and remain_n > opaque_n * 0.5:
                    alpha = alpha.copy()
                    alpha[remove] = 0
                    arr[..., 3] = alpha
                    # 缩放前先把透明区的 RGB 填成前景色，否则 LANCZOS
                    # 会把透明黑像素混进边缘，缩放后又会变成黑边。
                    arr = _fill_transparent_rgb(arr)
                    img = Image.fromarray(arr, "RGBA")

                    orig_bbox = _bbox(np.asarray(orig_a) > 0)
                    new_bbox = _bbox(alpha > 0)
                    if orig_bbox and new_bbox:
                        ow, oh = orig_bbox[2] - orig_bbox[0], orig_bbox[3] - orig_bbox[1]
                        nw, nh = new_bbox[2] - new_bbox[0], new_bbox[3] - new_bbox[1]
                        sw, sh = ow / max(1, nw), oh / max(1, nh)
                        if (sw > 1.02 or sh > 1.02) and 0.8 <= sw <= 1.3 and 0.8 <= sh <= 1.3:
                            crop = img.crop(new_bbox)
                            scaled = crop.resize((ow, oh), Image.LANCZOS)
                            fitted = Image.new("RGBA", img.size, (0, 0, 0, 0))
                            fitted.paste(scaled, (orig_bbox[0], orig_bbox[1]))
                            img = fitted

        arr = np.asarray(img.convert("RGBA")).copy()
        arr = _recolor_dark_edge(arr, original=original)
        arr = _fill_transparent_rgb(arr)
        arr[..., 3] = np.asarray(img.getchannel("A"))
        return Image.fromarray(arr, "RGBA")
    except Exception:
        # 依赖缺失时退回单纯的 alpha 约束
        merged = ImageChops.multiply(new_img.getchannel("A"), orig_a)
        out = new_img.copy()
        out.putalpha(merged)
        return out


def apply_color_lock(new_img: Image.Image, original: Image.Image,
                     sat_power: float = 1.0, val_power: float = 0.9,
                     edge_ref: Image.Image = None) -> Image.Image:
    """把生成图的主色相/饱和度/明度往原图拉回来，只改颜色，不改形状。

    用于用户明确要求“颜色不变、只改形状”的部件。取 HSV 的中位数做柔和
    校正（不是硬调色），保留生成图自己的高光、暗部和材质层次。
    edge_ref 是外轮廓描边的参考图；编辑旧成品时传源资产，避免成品里
    已经丢失的黑描边被当成“原样”继续保留。
    """
    if new_img.mode != "RGBA":
        new_img = new_img.convert("RGBA")
    if original.size != new_img.size:
        original = original.resize(new_img.size, Image.LANCZOS)

    hsv_new = new_img.convert("HSV")
    hsv_org = original.convert("HSV")
    Hn, Sn, Vn = [np.asarray(c).astype(np.float32) for c in hsv_new.split()]
    Ho, So, Vo = [np.asarray(c).astype(np.float32) for c in hsv_org.split()]
    alpha = np.asarray(new_img.getchannel("A"))
    org_a = np.asarray(original.getchannel("A"))

    def stats(H, S, V, A):
        m = (A >= 250) & (S > 110) & (V > 35)
        if not m.any():
            m = A > 0
        if not m.any():
            return None
        return (float(np.median(H[m])), float(np.median(S[m])), float(np.median(V[m])))

    sn = stats(Hn, Sn, Vn, alpha)
    so = stats(Ho, So, Vo, org_a)
    if sn is None or so is None:
        return new_img

    dh = so[0] - sn[0]
    if dh > 127.5:
        dh -= 255.0
    elif dh < -127.5:
        dh += 255.0
    ss = (so[1] / max(sn[1], 1.0)) ** sat_power
    vs = (so[2] / max(sn[2], 1.0)) ** val_power
    # 已经很接近就不动，避免把用户故意改的颜色拉回去。
    if abs(dh) < 2.0 and 0.95 <= ss <= 1.05 and 0.95 <= vs <= 1.05:
        return new_img

    H2 = np.mod(Hn + dh, 255.0)
    S2 = np.clip(Sn * min(2.0, max(0.5, ss)), 0, 255)
    V2 = np.clip(Vn * min(2.0, max(0.5, vs)), 0, 255)
    hsv2 = Image.merge("HSV", (
        Image.fromarray(H2.astype(np.uint8), "L"),
        Image.fromarray(S2.astype(np.uint8), "L"),
        Image.fromarray(V2.astype(np.uint8), "L"),
    ))
    rgb = hsv2.convert("RGB")
    out = rgb.convert("RGBA")
    out.putalpha(new_img.getchannel("A"))
    arr = np.asarray(out).copy()
    arr = _recolor_dark_edge(arr, original=edge_ref if edge_ref is not None else original)
    arr = _fill_transparent_rgb(arr)
    arr[..., 3] = alpha
    return Image.fromarray(arr, "RGBA")


def feather_alpha(img: Image.Image, radius: int = 1) -> Image.Image:
    """轻微柔化 alpha 边缘，避免贴回后出现硬边。"""
    if radius <= 0:
        return img
    from PIL import ImageFilter

    a = img.getchannel("A").filter(ImageFilter.GaussianBlur(radius))
    out = img.copy()
    out.putalpha(a)
    return out


def make_thumb(img: Image.Image, side: int = 96, bg=(24, 26, 32, 255),
               checker: bool = True) -> Image.Image:
    """生成缩略图。

    checker=True 时铺棋盘底（单张预览用）；checker=False 时只保留透明底，
    适合拼总览图，让网页端用 CSS 统一画棋盘。
    """
    w, h = img.size
    scale = min(side / max(w, 1), side / max(h, 1), 1.0)
    tw, th = max(1, int(w * scale)), max(1, int(h * scale))
    thumb = img.resize((tw, th), Image.LANCZOS)

    canvas = Image.new("RGBA", (side, side), bg)
    if checker:
        cell = 8
        for yy in range(0, side, cell):
            for xx in range(0, side, cell):
                if (xx // cell + yy // cell) % 2 == 0:
                    canvas.paste((34, 37, 45, 255), (xx, yy, min(xx + cell, side), min(yy + cell, side)))
    canvas.alpha_composite(thumb, ((side - tw) // 2, (side - th) // 2))
    return canvas


def compose_sheet(regions_img: list, cols: int, thumb_side: int = 96, pad: int = 8) -> Image.Image:
    """把多块缩略图拼成一张总览图（用于快速预览整张图集）。"""
    if not regions_img:
        return Image.new("RGBA", (thumb_side, thumb_side), (0, 0, 0, 0))
    rows = (len(regions_img) + cols - 1) // cols
    cell = thumb_side + pad
    sheet = Image.new("RGBA", (cols * cell + pad, rows * cell + pad), (18, 20, 25, 255))
    for i, im in enumerate(regions_img):
        r, c = divmod(i, cols)
        sheet.alpha_composite(im, (pad + c * cell, pad + r * cell))
    return sheet
