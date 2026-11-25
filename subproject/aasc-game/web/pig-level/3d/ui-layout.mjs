// 坐标采用屏幕左上角原点；安全区避开羊皮纸内框、缺口及右下卷角，额外留出按钮悬停放大的空间。
export function settingsLayout(width, height) {
    const wide = (width >= 900 && height < 800) || (width >= 540 && height < 480);
    const w = Math.min(wide ? 960 : 560, width - 20);
    const preferredH = wide ? 640 : Math.min(850, (Math.min(462, w * 316 / 360 - 36) + 220) * 460 / 370);
    const h = Math.min(preferredH, height - 20);
    const panel = { x: (width - w) / 2, y: (height - h) / 2, w, h };
    const safe = { x: panel.x + w * 22 / 360 + 10, y: panel.y + h * 48 / 460 + 10,
        w: w * 316 / 360 - 20, h: h * 370 / 460 - 20 };
    const content = { x: safe.x + 8, y: safe.y + 8, w: safe.w - 16, h: safe.h - 16 };
    const titleH = Math.min(28, h * 0.045);
    const title = { x: panel.x + w * 0.22, y: panel.y + h * 24 / 460 - titleH / 2, w: w * 0.56, h: titleH };
    const closeSize = Math.min(34, Math.max(24, h * 0.1));
    const close = { x: panel.x + w * 0.91 - closeSize / 2, y: panel.y + h * 24 / 460 - closeSize / 2, w: closeSize, h: closeSize };
    const gap = 6;
    const rowH = wide ? Math.min(30, (content.h - gap * 4) / 5) : Math.min(30, Math.max(18, (content.h - 138) / 5));
    const controlsH = rowH * 5 + gap * 4;
    const dialSize = Math.max(1, Math.min(462, wide ? Math.min((content.w - 20) * 0.6, content.w - 244) : content.w,
        wide ? content.h : content.h - controlsH - 10));
    const dial = { x: wide ? content.x : content.x + (content.w - dialSize) / 2,
        y: content.y + (content.h - (wide ? dialSize : dialSize + controlsH + 10)) / 2, w: dialSize, h: dialSize };
    const column = wide ? { x: dial.x + dialSize + 20, w: content.w - dialSize - 20 } : content;
    const controlsY = wide ? content.y + (content.h - controlsH) / 2 : dial.y + dialSize + 10;
    const rows = [
        ['quality-auto', 'quality-high', 'quality-medium', 'quality-low'],
        ['music', 'sfx'], ['time-cycle', 'cam-reset'], ['toggle-2d-controls', 'view-2d'],
        ['campaign-toggle', 'environment-debug', 'map-editor']
    ];
    const controls = rows.flatMap((names, row) => {
        const spacing = names.length === 2 ? 12 : names.length === 3 ? 10 : 6;
        const buttonW = (column.w - spacing * (names.length - 1)) / names.length;
        return names.map((name, index) => ({ name, x: column.x + index * (buttonW + spacing),
            y: controlsY + row * (rowH + gap), w: buttonW, h: rowH }));
    });
    return { panel, safe, title, close, dial, controls };
}

// 按实际字宽调整字号；最小字号仍超宽时省略尾部，避免 Canvas 的 maxWidth 将字形压扁。
export function fitLabel(ctx, value, maxWidth, fontSize, maxHeight, weight = 800) {
    const text = String(value ?? '');
    const preferred = Math.max(8, Math.min(fontSize, maxHeight));
    const minimum = Math.min(10, preferred);
    const font = size => `${weight} ${size}px system-ui, "Noto Sans SC", sans-serif`;
    ctx.font = font(preferred);
    const size = Math.max(minimum, Math.min(preferred, preferred * maxWidth / Math.max(1, ctx.measureText(text).width)));
    ctx.font = font(size);
    if (ctx.measureText(text).width <= maxWidth) return text;
    const chars = Array.from(text);
    while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) chars.pop();
    return chars.length ? chars.join('') + '…' : '';
}
