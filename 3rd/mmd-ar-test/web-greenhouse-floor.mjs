// 拼石地面。将石纹、镶线与花章分开采样，重复平铺时中央图案只出现一次。
function stoneTiles(kit) {
    const rand = kit.random(718);
    return kit.texture(1024, 1024, (ctx, w) => {
        const s = w / 4;
        const tones = ['#baa58d', '#c3ac98', '#ad9b8a', '#bac1b5', '#b9b7a5', '#d1b9a1', '#c7b6a3', '#c0a893'];
        ctx.fillStyle = '#624e41';
        ctx.fillRect(0, 0, w, w);
        for (let i = 0; i < 4; ++i) for (let j = 0; j < 4; ++j) {
            ctx.save();
            ctx.translate(i*s, j*s);
            ctx.beginPath();
            ctx.rect(3, 3, s-6, s-6);
            ctx.clip();
            ctx.fillStyle = tones[(i * 5 + j * 3) % tones.length];
            ctx.fill();
            for (let vein = 0; vein < 80; ++vein) {
                const base = rand() * s * 1.3;
                const d = rand() * 60;
                ctx.lineWidth = rand() * 7 + .7;
                ctx.strokeStyle = vein % 2 ? '#ffedda22' : '#7c5c4712';
                ctx.beginPath();
                ctx.moveTo(0, base);
                for (let x = 0; x <= s; x += 4) {
                    ctx.lineTo(x, base - x*.43 + Math.sin(x*.047+d)*8 + Math.sin(x*.13+base)*3 + rand()*6);
                }
                ctx.stroke();
            }
            for (let dot = 0; dot < 180; ++dot) {
                ctx.fillStyle = dot%2 ? '#ffffff23' : '#683f211a';
                ctx.fillRect(s*rand(),s*rand(),1+rand()*4,rand()*4);
            }
            for (const [margin, thickness, color] of [[5,7,'#b29072'],[9,1.6,'#ffdfb0'],[12,2,'#8c7357']]) {
                ctx.strokeStyle = color;
                ctx.lineWidth = thickness;
                ctx.strokeRect(margin,margin,s-2*margin,s-2*margin);
            }
            ctx.restore();
        }
        // 在砖角镶入圆形黄铜铆钉。
        for (let x=0;x<=4;++x) for (let y=0;y<=4;++y) {
            ctx.beginPath();
            ctx.arc(x*s,y*s,7.5,0,kit.TAU);
            ctx.fillStyle = '#d5a775';
            ctx.fill();
            ctx.strokeStyle = '#715236';
            ctx.lineWidth = 2;
            ctx.stroke();
        }
    }, true);
}

function medallion(kit) {
    return kit.texture(768, 768, (ctx, w, h) => {
        ctx.translate(w/2,h/2);
        ctx.scale(3.8,3.8);
        const rim = (size, color, stroke, thick) => {
            ctx.beginPath();
            ctx.arc(0,0,size,0,kit.TAU);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.strokeStyle = stroke;
            ctx.lineWidth = thick;
            ctx.stroke();
        };
        rim(99,'#c09c72','#4f3627',1.5);
        rim(96.4,'#e0c293','#fbe3b2',1.2);
        rim(94.5,'#dbc7b0','#865c41',1.3);
        rim(89,'#ceb097','#b28c6c',.6);
        for (let i = 0; i < 12; ++i) {
            ctx.save();
            ctx.rotate(i * kit.TAU / 12);
            ctx.beginPath();
            ctx.moveTo(0, 16);
            ctx.bezierCurveTo(-6,36,-31,62,-12,79);
            ctx.lineTo(0,91);
            ctx.lineTo(12,79);
            ctx.bezierCurveTo(31,62,6,36,0,16);
            ctx.fillStyle = i%2 ? '#c4b9a3' : '#e3d7c4';
            ctx.fill();
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = '#976a4d';
            ctx.stroke();
            for (const sign of [-1,1]) {
                ctx.save();
                ctx.scale(sign,1);
                ctx.beginPath();
                ctx.moveTo(0, 28);
                ctx.bezierCurveTo(0,44,24,59,9,70);
                ctx.bezierCurveTo(-1,76,1,56,8,63);
                ctx.bezierCurveTo(2,56,10,52,14,62);
                ctx.bezierCurveTo(14,55,1,49,0,28);
                ctx.fillStyle = '#a98160';
                ctx.fill();
                ctx.strokeStyle = '#835b45';
                ctx.lineWidth = .68;
                ctx.stroke();
                ctx.restore();
            }
            ctx.translate(0,78);
            rim(3.4,'#cf9983','#886346',.55);
            ctx.restore();
        }
        rim(27,'#edd3af','#98654a',1.6);
        rim(24,'#b28774','#af7954',1);
        for (let i = 0; i < 8; ++i) {
            ctx.rotate(kit.TAU/8);
            ctx.beginPath();
            ctx.ellipse(0,12,4.8,10.2,0,0,kit.TAU);
            ctx.fillStyle = '#dcc0a0';
            ctx.fill();
        }
        rim(6.8,'#ce9873','#925740',.8);
    });
}

export function buildFloor(kit) {
    const { root, T, mesh, pbr, clock } = kit;
    const { halfWidth, back, bay, yaw, panes } = kit.gallery;
    const rotation = new T.Vector2(Math.cos(yaw),Math.sin(yaw));
    const layout = new T.Vector3(halfWidth,back,bay/panes);
    // 拼花与接触暗部进入漫反射，潮湿区域的表面更光滑。窗格与灯光只进入镜面辐射，
    // 由 Three.js 根据入射角和表面粗糙度计算反光强度，不在地砖颜色里画固定的白色高光。
    const mat = pbr.material('GreenhouseWetMarble',{
        options: { roughness:.46, ior:1.5, envMapIntensity:.47, specularIntensity:.65 },
        uniforms: {
            paving: { value:stoneTiles(kit) }, inlay: { value:medallion(kit) },
            hallRotation: { value:rotation }, layoutDimensions: { value:layout }, t:clock
        },
        declarations: `
            uniform sampler2D paving;
            uniform sampler2D inlay;
            uniform vec2 hallRotation;
            uniform vec3 layoutDimensions;
            uniform float t;
            float pool(vec2 p,vec2 center,vec2 size) {
                vec2 d=(p-center)/size;
                return exp(-dot(d,d));
            }`,
        surface: `
            vec2 p=vec2(vRoom.x,-vRoom.y);
            vec2 stoneUv=mat2(.858,.514,-.514,.858)*p/2.18;
            vec3 c=texture2D(paving,stoneUv).rgb;
            vec2 mark=(p-vec2(.685,-.18))/1.09;
            vec4 rose=texture2D(inlay,mark+.5);
            c=mix(c,rose.rgb,rose.a*(1.-smoothstep(.497,.50,length(mark))));
            vec2 along=mat2(.82,-.573,.573,.82)*(p-vec2(1.31,-1.47));
            // 只保留固定家具底部的接触暗部。人物和投影方向全部由实时阴影贴图决定。
            float shade=1.-.48*pool(along,vec2(0.),vec2(1.56,.55));
            shade*=1.-.39*pool(p,vec2(-1.38,.84),vec2(.92,1.86));
            shade*=1.-.25*pool(p,vec2(2.15,.62),vec2(.64,.83));
            shade*=1.-.32*pool(p,vec2(-.56,.77),vec2(.22,.175));
            shade*=1.-.24*pool(p,vec2(-.45,-3.45),vec2(1.48,.69));
            float ripple=.042*sin(53.*p.x+sin(p.y*71.))+.036*sin(212.*p.y+t*.46);
            float wet=smoothstep(.29,.71,.43+.22*sin(p.x*8.4+2.*sin(10.*p.y))+.19*sin(p.y*9.47)+ripple);
            vec2 grooves=abs(fract(stoneUv*4.)-.5);
            float grout=smoothstep(.478,.499,max(grooves.x,grooves.y));
            roughnessFactor=mix(.46,.18,wet)+.16*grout;
            normal=normalize(normal+mat3(viewMatrix)*vec3(.072*ripple,0.,.004*sin(56.*p.y+t*.3))*wet);
            c=c*(.633+.107*sin(p.x*5.+p.y*3.))+vec3(.064,.037,.024);
            diffuseColor.rgb=c*shade*(1.-.096*wet);`,
        radiance: `
            vec3 bounce=inverseTransformDirection(reflect(-geometryViewDir,normal),viewMatrix);
            // 在花房局部坐标中求反射线与最近一排窗的交点，让水光随环绕视角移动。
            mat2 inverseHall=mat2(hallRotation,-hallRotation.y,hallRotation.x);
            vec2 origin=inverseHall*p;
            vec2 ray=inverseHall*bounce.xz;
            float side=(layoutDimensions.x-sign(ray.x)*origin.x)/max(.001,abs(ray.x));
            float rear=(origin.y-layoutDimensions.y)/max(.001,-ray.y);
            float distanceToWall=min(side,rear);
            float y=bounce.y*distanceToWall;
            vec2 hit=origin+distanceToWall*ray;
            float stride=side<rear ? (hit.y-layoutDimensions.y)/layoutDimensions.z : (hit.x+.9)/.6;
            float stripe=abs(sin(3.14159*stride+ripple));
            float windowGlow=smoothstep(.12,.52,stripe)*(1.-smoothstep(1.6,2.1,y));
            vec3 windows=vec3(.72,1.12,1.24)*windowGlow*(.23+.77*wet);
            windows+=vec3(.72,.85,.88)*wet*pow(1.-stripe,3.);
            vec3 lamps=vec3(1.,.514,.169)*pool(p,vec2(1.937,.912),vec2(.35,.619));
            lamps+=vec3(.94,.68,.43)*pool(p,vec2(.47+ripple,-.85),vec2(.115,1.15));
            lamps+=vec3(.62,.64,.69)*pool(p,vec2(1.079+ripple,.289),vec2(.096,.355));
            radiance+=envMapIntensity*shade*(windows*(1.05+1.17*wet)+lamps*(3.9+3.4*wet));`,
        output: 'outgoingLight=mix(outgoingLight,greenhouseDepth(outgoingLight,vViewPosition.z,0.),.83);'
    });
    const floor = mesh(root,new T.PlaneGeometry(8.8,11.6),mat,[0,-.003,0],[-Math.PI/2,0,0]);
    floor.name = 'GreenhouseMarbleFloor';
}
