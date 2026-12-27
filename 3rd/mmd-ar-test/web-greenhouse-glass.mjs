// 拱窗和穹顶的铅条图案在局部平面绘制。主要承重肋、窗框、柱头和圆窗另有实体厚度。
function glassPattern(kit, width, height, paint) {
    return kit.texture(width, height, (ctx, w, h) => {
        const rand = kit.random(709);
        ctx.save();
        paint(ctx, w, h, rand);
        ctx.restore();
        // 彩玻璃拼缝和细小气泡只生成一次。source-atop 不会重新填满透空的窗洞。
        ctx.globalCompositeOperation = 'source-atop';
        ctx.globalAlpha = .36;
        for (let i = 0; i < w * h / 54; ++i) {
            ctx.fillStyle = rand() < .5 ? '#65423e29' : '#ffffff4a';
            ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 4, 1 + rand() * 4);
        }
    });
}

function traceries(ctx, rand) {
    function trim(width, base = '#bb9e80') {
        ctx.lineJoin = 'round';
        for (const [factor, ink] of [[1, '#49372e'], [.86, base], [.62, '#765540'], [.45, '#f3d5ab'], [.21, '#c8a67f']]) {
            ctx.strokeStyle = ink;
            ctx.lineWidth = width * factor;
            ctx.stroke();
        }
    }
    function arch(x, y, width, spring, peak) {
        const r = width / 2;
        ctx.beginPath();
        ctx.moveTo(x - r, y);
        ctx.lineTo(x - r, spring);
        ctx.bezierCurveTo(x - r, spring + (peak - spring) * .52, x - r * .48, peak - (peak - spring) * .23, x, peak);
        ctx.bezierCurveTo(x + r * .48, peak - (peak - spring) * .23, x + r, spring + (peak - spring) * .52, x + r, spring);
        ctx.lineTo(x + r, y);
        ctx.closePath();
    }
    function mosaic(x, y, r, bright = false) {
        const colors = bright ? ['#fbe597', '#fff9c8', '#fbcbbb', '#e7adbc', '#ffe2d4']
            : ['#ce8297', '#f6c2d6', '#fff2cc', '#d88cb2', '#a8dad4', '#cd9ae1', '#ffddda'];
        const pick = () => colors[Math.floor(rand() * colors.length)];
        ctx.save();
        ctx.clip();
        ctx.fillStyle = pick();
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        for (let i = 0; i < 18; ++i) {
            const a = x + (rand() - .5) * 2 * r;
            const b = y + (rand() - .5) * 2 * r;
            ctx.globalAlpha = .62;
            ctx.fillStyle = pick();
            ctx.strokeStyle = '#89445164';
            ctx.lineWidth = .004;
            ctx.beginPath();
            ctx.moveTo(a, b);
            ctx.lineTo(a + (.12 + rand() * .53) * r, b + rand() * .5 * r);
            ctx.lineTo(a + (rand() - .5) * r, b - .5 * r);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }
        ctx.restore();
    }
    function rose(x, y, r, count) {
        ctx.save();
        ctx.translate(x, y);
        const ring = (size, width) => {
            ctx.beginPath();
            ctx.arc(0, 0, size * r, 0, Math.PI * 2);
            trim(r * width);
        };
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = '#edc7bc';
        ctx.fill();
        ring(1, .095);
        const s = Math.min(.39, 2.65 / count);
        for (let i = 0; i < count; ++i) {
            const petal = () => {
                ctx.beginPath();
                ctx.moveTo(0, .135 * r);
                ctx.bezierCurveTo(-s*r*.56,.43*r,-s*r*1.22,.69*r,-s*r*.54,.81*r);
                ctx.bezierCurveTo(-s*r*.63,.9*r,0,.96*r,0,.96*r);
                ctx.bezierCurveTo(0,.96*r,s*r*.63,.9*r,s*r*.54,.81*r);
                ctx.bezierCurveTo(s*r*1.22,.69*r,s*r*.56,.43*r,0,.135*r);
            };
            petal();
            mosaic(0, .56*r, .47*r);
            petal();
            trim(.052 * r, '#ceac96');
            ctx.beginPath();
            ctx.ellipse(0, r * .712, r * s * .38, r*.091, 0, 0, 2 * Math.PI);
            ctx.fillStyle = '#fff2ce';
            ctx.fill();
            trim(.019 * r);
            if (count > 4) {
                ctx.beginPath();
                ctx.moveTo(0,.60*r);
                ctx.lineTo(-s*r*.23,.52*r);
                ctx.lineTo(0,.33*r);
                ctx.lineTo(s*r*.23,.52*r);
                ctx.closePath();
                ctx.fillStyle = i%2 ? '#ffe4ee' : '#fff1c7';
                ctx.fill();
                trim(.019*r);
            }
            ctx.rotate(2 * Math.PI / count);
        }
        ring(.22, .09);
        mosaic(0, 0, .188 * r, true);
        ring(.17, .025);
        ctx.restore();
    }
    // 四叶窗的中心实际镂空。镜头转动时能透过每个花格看到后方同一片水景。
    function quatrefoil(x, y, radius) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(radius, radius);
        ctx.beginPath();
        ctx.moveTo(.41,.41);
        for (let i=0; i<4; ++i) {
            ctx.bezierCurveTo(.48,1.15,-.48,1.15,-.41,.41);
            ctx.rotate(Math.PI / 2);
        }
        ctx.closePath();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        trim(.16);
        ctx.restore();
    }
    return { arch, trim, rose, quatrefoil };
}

function makePane(kit, w, peak, spring, radius, count) {
    const h = 3.7;
    return glassPattern(kit, 768, 1280, (ctx, width, height, rand) => {
        ctx.translate(width / 2, height);
        ctx.scale(width / w, -height / h);
        const { arch, trim, rose, quatrefoil } = traceries(ctx, rand);
        const stone = ctx.createLinearGradient(0, 0, 0, h);
        stone.addColorStop(0, '#89766a');
        stone.addColorStop(.44, '#b09983');
        stone.addColorStop(.7, '#cfb9a3');
        stone.addColorStop(1, '#786256');
        ctx.fillStyle = stone;
        ctx.fillRect(-w / 2, 0, w, h);
        arch(0, .135, w - .08, spring, peak);
        const panel = ctx.createLinearGradient(-w/2,0,w/2,0);
        panel.addColorStop(0,'#785d4c');
        panel.addColorStop(.09,'#b39a83');
        panel.addColorStop(.53,'#d1beaa');
        panel.addColorStop(.94,'#ad9684');
        panel.addColorStop(1,'#615146');
        ctx.fillStyle = panel;
        ctx.fill();
        trim(.094);
        arch(0,.157,w-.17,spring-.032,peak-.066);
        trim(.024);
        const top = peak - .19;
        const roseY = top - radius;
        const paneTop = roseY - radius - .026;
        const dx = (w - .21) / count;
        for (let i = 0; i < count; ++i) {
            const x = dx * (i - (count - 1) / 2);
            const center = Math.abs(x) < .0001;
            const crest = paneTop + (center ? 0 : .09);
            const lower = crest - dx * .54;
            arch(x, .18, dx+.022, lower-.26, lower+.054);
            trim(.024);
            arch(x, .18, dx, lower - .30, lower);
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fill();
            ctx.globalCompositeOperation = 'source-over';
            trim(.041);
            const foot = crest - dx * .27;
            const lobe = dx * .247;
            quatrefoil(x, foot, lobe);
            ctx.beginPath();
            ctx.ellipse(x, foot, lobe * 1.09, lobe * 1.09, 0, 0, Math.PI * 2);
            trim(.021);
            for (const side of [-1,1]) {
                ctx.beginPath();
                ctx.moveTo(x+side*dx*.46,lower-.16);
                ctx.quadraticCurveTo(x+side*dx*.38,foot,x+side*.021,crest+.017);
                trim(.016);
            }
        }
        rose(0, roseY, radius, radius > .47 ? 12 : 8);
        for (const sign of [-1, 1]) {
            rose(sign * (w / 2 - .242), roseY - radius * .58, .126, 4);
        }
    });
}

function makeVault(kit) {
    return glassPattern(kit, 768, 1024, (ctx, w, h, rand) => {
        ctx.scale(w / 2, h / 3);
        const { rose, trim } = traceries(ctx, rand);
        const colors = ['#e4c7c6', '#fff1cf', '#efded0', '#f4c7cf', '#fce4ba', '#b9e2dc', '#dbc2e0'];
        for (let i = -2; i <= 10; ++i) for (let j = -1; j <= 6; ++j) {
            const x = .4 * j + (i & 1) * .2;
            const y = .375 * i;
            ctx.beginPath();
            ctx.moveTo(x, y + .375);
            ctx.lineTo(x + .2, y);
            ctx.lineTo(x, y - .375);
            ctx.lineTo(x - .2, y);
            ctx.closePath();
            ctx.fillStyle = colors[Math.floor(rand() * colors.length)];
            ctx.fill();
            ctx.strokeStyle = '#79665a';
            ctx.lineWidth = .008;
            ctx.stroke();
        }
        for (const x of [.06, .25, 1.75, 1.94]) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, 3);
            trim(.027);
        }
        for (const y of [.75, 2.25]) {
            rose(1, y, .54, 10);
            for (const x of [.36, 1.64]) rose(x, y, .124, 4);
        }
    });
}

// 水景在窗框外独立一层。亮纹在水面附近密集，越靠近地面越深，透过不同窗格仍保持连续。
function marineTexture(kit, seed) {
    return kit.texture(1536, 768, (ctx, w, h) => {
        const rand = kit.random(seed);
        const ocean = ctx.createLinearGradient(0, 0, 0, h);
        for (const [stop, color] of [[0, '#d9fffc'], [.31, '#88e6ef'], [.5, '#39b9d3'], [.79, '#0d6b8a'], [1, '#193f53']]) {
            ocean.addColorStop(stop, color);
        }
        ctx.fillStyle = ocean;
        ctx.fillRect(0, 0, w, h);
        for (let i = 0; i < 110; ++i) {
            const x = rand() * w;
            const beam = ctx.createLinearGradient(x, h * .27, x - 120, h);
            beam.addColorStop(0, '#ebffff19');
            beam.addColorStop(.58, '#abfaff09');
            beam.addColorStop(1, '#97fffa00');
            ctx.fillStyle = beam;
            ctx.beginPath();
            ctx.moveTo(x, h * .23);
            ctx.lineTo(x + 42 * rand(), h * .23);
            ctx.lineTo(x - 72 - 52 * rand(), h);
            ctx.lineTo(x - 155, h);
            ctx.fill();
        }
        for (let i = 0; i < 650; ++i) {
            const x = rand() * w, y = h * (.25 + rand() * .32);
            ctx.lineWidth = .6 + rand() * 2;
            ctx.strokeStyle = '#ffffff' + (36 + Math.round(92 * rand())).toString(16);
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.quadraticCurveTo(x + 23, y - 6, x + 26 + 53 * rand(), y - 3);
            ctx.stroke();
        }
        for (let j = 0; j < 330; ++j) {
            const x = rand() * w, y = rand() * h;
            ctx.fillStyle = '#d3fffd9e';
            ctx.beginPath();
            ctx.arc(x, y, rand() * 1.7 + .25, 0, kit.TAU);
            ctx.fill();
        }
        // 远处鱼群以不同尺度排列，背鳍和腹部色调分开。
        for (let k = 0; k < 11; ++k) {
            const cx = rand() * w, cy = (rand() * .36 + .44) * h;
            const sign = k % 2 ? 1 : -1;
            for (let i = 0; i < 12; ++i) {
                ctx.save();
                const size = rand() * 8 + 3.5;
                ctx.translate(cx + rand() * 124, cy + 55 * (rand() - .5));
                ctx.rotate((rand() - .55) * .44);
                ctx.scale(size * sign, size);
                ctx.strokeStyle = '#12405966';
                ctx.lineWidth = .07;
                ctx.fillStyle = k % 3 ? '#bbe3d7a6' : '#f3db92c0';
                ctx.beginPath();
                ctx.moveTo(-1, 0);
                ctx.quadraticCurveTo(-.5, -.54, .64, -.05);
                ctx.lineTo(1, -.29);
                ctx.lineTo(1, .24);
                ctx.lineTo(.64, .06);
                ctx.quadraticCurveTo(-.35, .62, -1, 0);
                ctx.fill();
                ctx.stroke();
                ctx.restore();
            }
        }
        // 伞体由同心透光层、口腕和细触须组成。
        for (const [px, py, size] of [[.727, .487, 1.12], [.716, .665, .61], [.42, .52, .52], [.167, .615, .97], [.639,.53,.54]]) {
            ctx.save();
            ctx.translate(px * w, py * h);
            ctx.rotate(-.36);
            ctx.scale(size, size);
            for (let i = 0; i < 15; ++i) {
                ctx.lineWidth = i % 3 ? .55 : 1.1;
                ctx.strokeStyle = i % 3 ? '#fbeaffbc' : '#f0b5e794';
                ctx.beginPath();
                const x = (rand() - .5) * 24;
                ctx.moveTo(x, 0);
                ctx.bezierCurveTo(x + 10, 25, x - 16, 20, x - 1, 30 + 45 * rand());
                ctx.stroke();
            }
            const bell = ctx.createRadialGradient(-4, 2, 1, 0, 0, 21);
            bell.addColorStop(0, '#efa8e0');
            bell.addColorStop(.6, '#d8c2ffaa');
            bell.addColorStop(1, '#fffcfd');
            ctx.fillStyle = bell;
            ctx.strokeStyle = '#fffaf4';
            ctx.beginPath();
            ctx.ellipse(0, 0, 20, 16, 0, Math.PI, Math.PI * 2);
            ctx.quadraticCurveTo(3, 3, -20, 0);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
        }
        for (let i = 0; i < 180; ++i) {
            const x = rand() * w, tall = 20 + Math.pow(rand(), 4) * 225;
            const dx = (rand() - .5) * 81;
            ctx.fillStyle = ['#417f89a0', '#8caf7fb0', '#438473a0', '#7dbfb7a0', '#849ea7a0'][i % 5];
            ctx.beginPath();
            ctx.moveTo(x, h);
            ctx.bezierCurveTo(x - 43, h - tall * .56, x + 44, h - tall * .7, x + dx, h - tall);
            ctx.bezierCurveTo(x + 69, h - tall * .7, x - 14, h - tall * .5, x + 26, h);
            ctx.fill();
        }
    });
}

function addOcean(kit, parent, w, x, z, yaw, seed) {
    const material = kit.effect(`
        uniform sampler2D sea;
        vec4 paint(){
            vec2 uv = vUv;
            uv.x += .0017*sin(uv.y*44.+uv.x*31.+t*.7);
            uv.y += .0008*sin(uv.x*117.-t*1.17);
            vec3 col = texture2D(sea,uv).rgb;
            float sun = pow(.5+.5*sin(uv.x*95.-uv.y*18.+sin(t*.55+uv.x*45.)),5.);
            float ray = pow(.5+.5*sin(uv.x*34.+uv.y*11.+sin(t*.28+uv.x*15.)),3.);
            float upper = smoothstep(.18,.95,uv.y);
            // 保持窗外上层水景的清透冷光与青蓝光束，与室内暖灯形成鲜明冷暖对比。
            vec3 clearWater = col*mix(vec3(.96,1.02,1.05),vec3(1.06,1.15,1.18),upper);
            vec3 shimmer = vec3(.052,.118,.138)*sun*smoothstep(.04,.85,uv.y)
                         + vec3(.028,.082,.108)*ray*upper;
            return vec4(clearWater + shimmer, 1.);
        }`, { sea: { value: marineTexture(kit, seed) } }, { side: kit.T.FrontSide, depthResponse:.52 });
    const view = kit.mesh(parent, new kit.T.PlaneGeometry(w, 3.72), material, [x, 1.85, z], [0, yaw, 0]);
    view.name = 'GreenhouseWaterGarden';
    return view;
}

export function buildGlasshouse(kit) {
    const { T, root, group, mesh, cylinder, rod, tube, ring, box, surface } = kit;
    const { halfWidth: half, back, bay, yaw, panes } = kit.gallery;
    const hall = group(root, 'GreenhouseVault', [0, 0, 0], yaw);
    const front = back + bay * 4;
    const umber = 0x765640, marble = 0xdec7a7, gold = 0xd5a35b;
    const deepWater = addOcean(kit, hall, 6, 0, back - .28, 0, 35);
    for (const sign of [-1, 1]) addOcean(kit, hall, 9.45, sign * (half + .27), -.79, -sign * Math.PI / 2, 57 + sign);

    function column(parent, x, y) {
        cylinder(parent, [x, y / 2, .008], .073, .086, y, umber, 'stone');
        for (const dx of [-1, 0, 1]) {
            rod(parent, [x+dx*.053, .1, .055], [x+dx*.053, y, .055], dx ? .025 : .039, marble, 'marble', 10);
        }
        for (const [height, radius, tint] of [[.11,.119,marble],[.22,.099,gold],[y-.18,.097,marble],[y-.09,.098,gold],[y,.12,marble]]) {
            cylinder(parent, [x, height, .02], radius, radius, .057, tint, tint===gold ? 'brass' : 'marble');
            ring(parent, [x, height+.024, .02], radius, .009, umber, 'stone', true, 16);
        }
        cylinder(parent, [x,y-.044,.02], .124, .088, .083, marble, 'marble');
    }
    function windows(name, w, peak, spring, r, n) {
        const map = makePane(kit, w, peak, spring, r, n);
        // 朝向室内的单面窗格从外侧观察时不挡住角色，镂空处仍能直接看到窗外。
        // 采用暖白浅香槟基调，消除后墙上方的偏灰实墙感并保留彩窗透光层次。
        const mat = kit.pbr.glazing({
            map, alphaTest:.54, fog:false, color:0xe6ded4, emissiveMap:map, emissive:0xa6968e
        });
        const plane = new T.PlaneGeometry(w + .005, 3.7);
        return (parent, x) => {
            const section = group(parent, name, [x, 0, 0]);
            mesh(section, plane, mat, [0, 1.85, 0]);
            const center = peak - .19 - r;
            ring(section, [0, center, .022], r, .024, umber, 'stone', false, 64);
            ring(section, [0, center, .044], r, .011, gold, 'brass', false, 64);
            ring(section, [0, center, .03], r * .222, .014, gold, 'brass', false);
            const petalCount = r > .47 ? 12 : 8;
            for (let k = 0; k < petalCount; k++) {
                const a = k * kit.TAU / petalCount;
                const size = 2.65 / petalCount;
                const petal = [[0,.2], [-.49,.46], [-.76,.7], [-.54,.81], [0,.955], [.54,.81], [.76,.7], [.49,.46], [0,.2]];
                tube(section, petal.map(([u,y])=>[r*(u*size*Math.cos(a)-y*Math.sin(a)),center+r*(u*size*Math.sin(a)+y*Math.cos(a)),.022]),
                    .0085, 0xa47d63, 'bronze', 12, false, 5);
            }
            for (const sign of [-1, 1]) {
                const x0 = sign*(w/2 - .046);
                const arch = [[1,0],[.98,.23],[.84,.48],[.56,.72],[0,1]];
                const ribs = [[.017,.058,umber,'stone'],[.061,.042,marble,'marble'],[.098,.012,gold,'brass']];
                for (const [d, radius, tint, finish] of ribs) {
                    tube(section, arch.map(([u,y])=> [x0*u,spring+(peak-spring)*y,d]), radius, tint, finish, 16);
                }
            }
            for (let i = 1; i < n; ++i) {
                const dx = (i/n - .5) * (w-.21);
                const y = center - r - .29;
                rod(section, [dx, .17, .016], [dx, y, .016], .019, marble, 'marble');
                cylinder(section, [dx, y-.066,.016], .039,.021,.094, gold, 'brass');
            }
            box(section, [0,.102,.026], [w,.2,.095], marble, 'marble');
            for (const y of [.06,.19]) box(section, [0,y,.056], [w,.026,.099], gold, 'brass');
        };
    }
    const nave = group(hall, 'GreenhouseRoseWall', [0,0,back]);
    const great = windows('GreenhouseGreatRose', 1.8, 3.3, 2.23, .545, 3);
    const side = windows('GreenhouseRose', 1.68, 2.76, 1.76, .358, 3);
    great(nave, 0);
    for (const sign of [-1, 1]) {
        side(nave, sign * 1.74);
        column(nave, sign * .9, 2.24);
        column(nave, sign * half, 1.82);
    }
    // 环绕到角色背面时需要正门一侧的窗景。复用后墙的平面与贴图，
    // 窗框的实体雕饰仍保留在主玫瑰窗，避免在参考图初始机位前插入遮挡。
    const entrance = nave.clone();
    entrance.name = 'GreenhouseEntrance';
    entrance.position.z = front;
    entrance.rotation.y = Math.PI;
    hall.add(entrance);
    const water = deepWater.clone();
    water.rotation.y = Math.PI;
    water.position.z = front+.28;
    hall.add(water);
    const gallery = windows('GreenhouseLancets', bay, 3.09, 1.99, .326, panes);
    for (const sign of [-1, 1]) {
        const wall = group(hall, 'GreenhouseGallery', [sign*half, 0, (back+front)/2], -sign*Math.PI/2);
        for (let i = 0; i < 4; ++i) gallery(wall, (i-1.5)*bay);
        for (let i = 0; i <= 4; ++i) {
            column(wall, (i-2)*bay, 1.945);
            const z = back + bay*i;
            rod(hall, [sign*half,1.91,z], [sign*half,2.3,z], .086, marble, 'marble');
        }
    }

    // 两侧尖拱在束柱上起券，弧形屋面跨过走廊。各段共用一幅彩玻璃纹理。
    const vaultMap = makeVault(kit);
    const vault = kit.pbr.glazing({
        map:vaultMap, side:T.DoubleSide, fog:false, color:0xf4ece4, emissiveMap:vaultMap, emissive:0xb8a89f
    });
    const ribAt = (sign, u, z, drop = 0) => {
        // 窗洞上方的拱腹随每个开间抬起，避免固定截面的筒拱横切两侧玫瑰窗。
        const lift = Math.pow(Math.abs(Math.sin((z-back)*Math.PI/bay)),.66);
        const fall = 1 - Math.sin(u*Math.PI/2);
        return [sign*half*Math.cos(u*Math.PI/2), 3.56 - 1.36*fall + 1.02*lift*fall**1.58-drop, z];
    };
    for (const sign of [-1, 1]) {
        const wing = group(hall,sign < 0 ? 'GreenhouseLeftRoof' : 'GreenhouseRightRoof');
        for (let j = 0; j < 4; j++) {
            const z = back + bay * j;
            mesh(wing, surface(24, 24, (u, v) => ribAt(sign, v, z + bay*u)), vault);
        }
        for (let j = 0; j <= 8; j++) {
            const z = back + bay * j / 2;
            const points = d => Array.from({length:17}, (_, n) => ribAt(sign, n/16, z, d));
            tube(wing, points(.014), j%2 ? .028 : .083, umber, 'stone', 32);
            tube(wing, points(.044), j%2 ? .016 : .063, marble, 'marble', 32);
            tube(wing, points(j%2 ? .06 : .104), .008, gold, 'brass', 32);
        }
        for (const u of [.28, .57, .84, 1]) {
            const line = d => Array.from({length:49}, (_,i)=>ribAt(sign,u,back+bay*i/12,d));
            tube(wing,line(.01),.035,umber, 'stone',72);
            tube(wing,line(.04),.019,marble, 'marble',72);
        }
    }
    return hall;
}
