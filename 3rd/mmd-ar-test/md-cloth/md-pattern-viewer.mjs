// MMD-AR 2D MD 板片（裁片展开图）实时查看面板（纯 ESM，Canvas 2D）
// 职责：基于真实量体网格提取左/右脚 2D 展开轮廓，标注袜口松紧边、脚底锚定边与左右闭环缝合边，
// 并实时叠加单脚卷边高度线、破洞抽丝（damageMap）与表面液体分布（liquidSolver），支持导出 PNG 模板。

/**
 * 从已量体生成的丝袜网格中提取单脚真实 2D 展开轮廓（逐行周长与纵向弧长）
 * @param {object} garment
 * @param {object} legPart { id, startVertex, count, cols?, rows? }
 */
export function extractLegPatternOutline(garment, legPart) {
  const pos = garment?.restPositions || garment?.positions;
  if (!pos || !legPart || legPart.count < 8) return null;

  // 自动推导单脚环向分段 cols 与纵向分段 rows
  const uv = garment.uvs;
  let cols = legPart.cols || 0;
  if (!cols && uv) {
    const start = legPart.startVertex;
    const v0 = uv[start * 2 + 1];
    for (let i = 1; i < legPart.count; i++) {
      if (Math.abs(uv[(start + i) * 2 + 1] - v0) > 1e-4) {
        cols = i;
        break;
      }
    }
  }
  if (cols < 4) return null;
  const rows = Math.max(1, Math.floor(legPart.count / cols) - 1);
  const rowWidths = new Float32Array(rows + 1);
  const rowHeights = new Float32Array(rows + 1);
  let maxWidth = 1e-4;
  let accumH = 0;

  for (let r = 0; r <= rows; r++) {
    let circum = 0;
    const rowStart = legPart.startVertex + r * cols;
    for (let c = 0; c < cols; c++) {
      const a = (rowStart + c) * 3;
      const b = (rowStart + ((c + 1) % cols)) * 3;
      circum += Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
    }
    rowWidths[r] = circum;
    if (circum > maxWidth) maxWidth = circum;

    if (r > 0) {
      let stepH = 0;
      const prevRowStart = legPart.startVertex + (r - 1) * cols;
      for (let c = 0; c < cols; c += Math.max(1, Math.floor(cols / 8))) {
        const a = (prevRowStart + c) * 3;
        const b = (rowStart + c) * 3;
        stepH += Math.hypot(pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]);
      }
      const samples = Math.ceil(cols / Math.max(1, Math.floor(cols / 8)));
      accumH += stepH / Math.max(1, samples);
    }
    rowHeights[r] = accumH;
  }

  return {
    id: legPart.id,
    cols,
    rows,
    rowWidths,
    rowHeights,
    maxWidth,
    totalHeight: Math.max(accumH, 1e-4),
  };
}

/**
 * 创建悬浮 2D MD 板片查看器窗口（隐藏时零渲染开销，打开时按 ~15fps 实时联动）
 */
export function createMdPatternViewer() {
  const win = document.createElement('div');
  win.id = 'mmdArMdPatternViewer';
  win.hidden = true;
  win.style.cssText = [
    'position:fixed',
    'left:14px',
    'bottom:14px',
    'z-index:9990',
    'width:min(450px,calc(100vw - 28px))',
    'border-radius:12px',
    'background:rgba(16,21,33,0.92)',
    'border:1px solid rgba(117,139,255,0.55)',
    'box-shadow:0 10px 28px rgba(0,0,0,0.45)',
    'color:#eef2ff',
    'font-family:system-ui,-apple-system,sans-serif',
    'backdrop-filter:blur(8px)',
    'overflow:hidden',
  ].join(';');

  win.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid rgba(117,139,255,0.3);font-size:13px">
      <strong>2D MD 板片展开图（实时联动）</strong>
      <div style="display:flex;gap:6px;align-items:center">
        <button type="button" id="mmdArMdPatExport" style="padding:3px 8px;border:1px solid rgba(117,139,255,0.6);border-radius:6px;background:rgba(38,52,74,0.85);color:#fff;cursor:pointer;font-size:11px">导出 PNG</button>
        <button type="button" id="mmdArMdPatClose" style="padding:3px 8px;border:1px solid rgba(117,139,255,0.45);border-radius:6px;background:rgba(28,36,52,0.85);color:#fff;cursor:pointer;font-size:11px">关闭</button>
      </div>
    </div>
    <div style="padding:8px 10px 4px">
      <canvas id="mmdArMdPatCanvas" width="430" height="270" style="width:100%;height:auto;display:block;border-radius:8px;background:#0e1420"></canvas>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:10px;padding:4px 12px 8px;font-size:11px;opacity:0.9;align-items:center;justify-content:space-between">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <span style="color:#45e0d0">■ 袜口松紧边</span>
        <span style="color:#ff9e44">┄ 左右缝合边</span>
        <span style="color:#b78bfa">■ 脚底锚定</span>
        <span style="color:#ffe066">┄ 卷边线</span>
      </div>
      <span id="mmdArMdPatMeta" style="opacity:0.85">未穿戴丝袜</span>
    </div>
  `;

  win.addEventListener('click', (e) => e.stopPropagation());
  win.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.appendChild(win);

  const canvas = win.querySelector('#mmdArMdPatCanvas');
  const ctx = canvas.getContext('2d');
  const metaEl = win.querySelector('#mmdArMdPatMeta');
  const closeBtn = win.querySelector('#mmdArMdPatClose');
  const exportBtn = win.querySelector('#mmdArMdPatExport');

  let visible = false;
  let lastDrawTime = 0;
  let cachedOutlines = new Map();
  let lastGarmentId = null;

  // 离屏小画布用于把液体 DataTexture 高效叠加到 2D 板片
  const liqCanvas = document.createElement('canvas');
  const liqCtx = liqCanvas.getContext('2d');

  function setVisible(next) {
    visible = Boolean(next);
    win.hidden = !visible;
    if (visible) lastDrawTime = 0;
  }

  closeBtn.addEventListener('click', () => setVisible(false));
  exportBtn.addEventListener('click', () => {
    try {
      const a = document.createElement('a');
      a.download = 'md-cloth-pattern-2d.png';
      a.href = canvas.toDataURL('image/png');
      a.click();
    } catch {
      // 忽略导出异常
    }
  });

  function drawGridBackground(w, h) {
    ctx.fillStyle = '#0d1320';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(117,139,255,0.09)';
    ctx.lineWidth = 1;
    const step = 20;
    ctx.beginPath();
    for (let x = 0; x <= w; x += step) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = 0; y <= h; y += step) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();
  }

  function buildPanelPath(outline, box) {
    const { rows, rowWidths, rowHeights, maxWidth, totalHeight } = outline;
    const cx = box.x + box.w * 0.5;
    const toY = (r) => box.y + box.h - (rowHeights[r] / totalHeight) * box.h;
    const toHalfW = (r) => (rowWidths[r] / maxWidth) * (box.w * 0.48);

    const path = new Path2D();
    for (let r = 0; r <= rows; r++) {
      const x = cx - toHalfW(r);
      const y = toY(r);
      if (r === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
    for (let r = rows; r >= 0; r--) {
      path.lineTo(cx + toHalfW(r), toY(r));
    }
    path.closePath();
    return { path, cx, toY, toHalfW };
  }

  function drawSinglePanel(outline, box, legRuntime, rollProgress, label, cuffState = null) {
    const { path, cx, toY, toHalfW } = buildPanelPath(outline, box);
    const { rows } = outline;

    // 1. 板片底色与经纬网格
    ctx.save();
    ctx.fillStyle = 'rgba(62,88,138,0.34)';
    ctx.fill(path);
    ctx.clip(path);

    // 内部经纬线
    ctx.strokeStyle = 'rgba(155,185,255,0.18)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    const hSteps = 8;
    for (let k = 1; k < hSteps; k++) {
      const r = Math.round((k / hSteps) * rows);
      const y = toY(r);
      const hw = toHalfW(r);
      ctx.moveTo(cx - hw, y);
      ctx.lineTo(cx + hw, y);
    }
    const vSteps = 6;
    for (let k = 1; k < vSteps; k++) {
      const frac = -1 + (2 * k) / vSteps;
      for (let r = 0; r <= rows; r++) {
        const x = cx + frac * toHalfW(r);
        const y = toY(r);
        if (r === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // 2. 叠加表面液体湿润区域（同步 liquidSolver）
    const liq = legRuntime?.liquidSolver;
    if (liq?.texture?.image?.data && liq.getStats().onMesh > 1e-3) {
      const lw = liq.width;
      const lh = liq.height;
      if (liqCanvas.width !== lw || liqCanvas.height !== lh) {
        liqCanvas.width = lw;
        liqCanvas.height = lh;
      }
      const imgData = liqCtx.createImageData(lw, lh);
      const src = liq.texture.image.data;
      const dst = imgData.data;
      for (let y = 0; y < lh; y++) {
        const srcRow = (lh - 1 - y) * lw; // UV v=1 在顶部
        const dstRow = y * lw;
        for (let x = 0; x < lw; x++) {
          const si = (srcRow + x) * 4;
          const di = (dstRow + x) * 4;
          const wet = Math.max(src[si], src[si + 1]);
          dst[di] = 110;
          dst[di + 1] = 205;
          dst[di + 2] = 255;
          dst[di + 3] = Math.min(200, Math.round(wet * 0.95));
        }
      }
      liqCtx.putImageData(imgData, 0, 0);
      ctx.drawImage(liqCanvas, box.x, box.y, box.w, box.h);
    }

    // 3. 叠加破洞与纵向抽丝（同步 damageMap Canvas）
    const dmgTex = legRuntime?.damageMap?.texture;
    if (dmgTex?.image && legRuntime.damageMap.getDamageStats().tearCount > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(dmgTex.image, box.x, box.y, box.w, box.h);
      ctx.restore();
    }

    // 4. 实时卷边曲线（跟随每列真实经纬弧度，不再是死板水平直线）
    const clampedRoll = Math.max(0, Math.min(0.88, Number(rollProgress) || 0));
    if (clampedRoll > 0.005) {
      const fracs = cuffState?.colCuffFractions;
      ctx.beginPath();
      ctx.moveTo(box.x, box.y);
      if (fracs && fracs.length > 2) {
        for (let k = 0; k < fracs.length; k++) {
          const x = box.x + (k / (fracs.length - 1)) * box.w;
          const y = box.y + box.h * (1 - fracs[k]);
          ctx.lineTo(x, y);
        }
      } else {
        const cuffY = toY(Math.round((1 - clampedRoll) * rows));
        ctx.lineTo(box.x, cuffY);
        ctx.lineTo(box.x + box.w, cuffY);
      }
      ctx.lineTo(box.x + box.w, box.y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,224,102,0.16)';
      ctx.fill();

      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      if (fracs && fracs.length > 2) {
        for (let k = 0; k < fracs.length; k++) {
          const x = box.x + (k / (fracs.length - 1)) * box.w;
          const y = box.y + box.h * (1 - fracs[k]);
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      } else {
        const cuffY = toY(Math.round((1 - clampedRoll) * rows));
        ctx.moveTo(box.x, cuffY);
        ctx.lineTo(box.x + box.w, cuffY);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    // 5. 描绘 MD 拓扑边界：左右闭环缝合边（橙虚线）、袜口松紧边（青）、脚底锚定边（紫）
    ctx.save();
    ctx.strokeStyle = '#ff9e44';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let r = 0; r <= rows; r++) {
      const x = cx - toHalfW(r);
      const y = toY(r);
      if (r === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    for (let r = 0; r <= rows; r++) {
      const x = cx + toHalfW(r);
      const y = toY(r);
      if (r === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // 顶部袜口松紧边
    const topY = toY(rows);
    const topHw = toHalfW(rows);
    ctx.strokeStyle = '#45e0d0';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(cx - topHw, topY);
    ctx.lineTo(cx + topHw, topY);
    ctx.stroke();

    // 底部脚底锚定边
    const botY = toY(0);
    const botHw = toHalfW(0);
    ctx.strokeStyle = '#b78bfa';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(cx - botHw, botY);
    ctx.lineTo(cx + botHw, botY);
    ctx.stroke();

    // 板片标题与实时卷边/破洞标注
    const tears = legRuntime?.damageMap?.getDamageStats?.().tearCount || 0;
    const rollPct = Math.round(clampedRoll * 100);
    ctx.fillStyle = '#dce6ff';
    ctx.font = '12px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      `${label} · 卷边${rollPct}%${tears > 0 ? ` · ${tears}破` : ''}`,
      cx,
      box.y - 8
    );
    ctx.restore();
  }

  /**
   * 实时渲染当前会话的左右脚 2D MD 板片展开图（节流 ~15fps，隐藏时直接跳过）
   */
  function render(session, now = performance.now()) {
    if (!visible) return;
    if (now - lastDrawTime < 66) return;
    lastDrawTime = now;

    const w = canvas.width;
    const h = canvas.height;
    drawGridBackground(w, h);

    const garment = session?.solver?.garment;
    if (!garment?.legParts?.length) {
      ctx.fillStyle = 'rgba(210,224,255,0.65)';
      ctx.font = '13px system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('请先点击「穿上过膝袜」生成 2D MD 板片', w * 0.5, h * 0.5);
      metaEl.textContent = '未穿戴丝袜';
      return;
    }

    if (garment.id !== lastGarmentId) {
      cachedOutlines.clear();
      for (const part of garment.legParts) {
        const outline = extractLegPatternOutline(garment, part);
        if (outline) cachedOutlines.set(part.id, outline);
      }
      lastGarmentId = garment.id;
    }

    const rolls = session.solver.getRollProgress?.() || { left: 0, right: 0 };
    const cuffStates = session.solver.getCuffStates?.() || [];
    const cuffById = new Map(cuffStates.map((c) => [c.legId, c]));
    const padX = 24;
    const gap = 24;
    const panelW = (w - padX * 2 - gap) * 0.5;
    const panelH = h - 46;
    const leftScreenBox = { x: padX, y: 28, w: panelW, h: panelH };
    const rightScreenBox = { x: padX + panelW + gap, y: 28, w: panelW, h: panelH };

    // 角色面向镜头时：角色右脚（right）在屏幕左侧，角色左脚（left）在屏幕右侧，与 3D 视口视觉完全对齐
    const rightOutline = cachedOutlines.get('right');
    const leftOutline = cachedOutlines.get('left');
    if (rightOutline) {
      drawSinglePanel(rightOutline, leftScreenBox, session.legRuntimes?.right, rolls.right, '右脚板片（左视）', cuffById.get('right'));
    }
    if (leftOutline) {
      drawSinglePanel(leftOutline, rightScreenBox, session.legRuntimes?.left, rolls.left, '左脚板片（右视）', cuffById.get('left'));
    }

    metaEl.textContent = `${garment.legParts.length} 片 · ${garment.vertexCount} 顶点 · ${garment.triCount} 面`;
  }

  function dispose() {
    win.remove();
  }

  return {
    element: win,
    setVisible,
    isVisible: () => visible,
    render,
    dispose,
  };
}
