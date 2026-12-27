// 在同一个闭合轮廓上分别放样玻璃、瓷沿和黄铜包边。以参考图前后错落的两端确定深度。
function basin(kit, impact) {
    const { T, root, group, mesh, pbr, clock, surface, solid, tube, orb, random } = kit;
    const rand = random(20261226);
    const tub = group(root, 'RainyGreenhouseTub', [1.32,.285,-1.28]);
    const rim = [[.13,-2.37],[.51,-2.94],[1.02,-2.61],[1.48,-1.98],[1.96,-1.65],[2.37,-1.09],
        [2.47,-.54],[2.17,-.30],[1.76,-.45],[1.23,-1.6],[.39,-1.81],[.13,-2.02]];
    const curve = new T.CatmullRomCurve3(rim.map(([x,z]) => new T.Vector3(x,0,z)), true);
    const count = 96;
    const samples = Array.from({ length:count }, (_,i) => {
        const p = curve.getPointAt(i/count).sub(tub.position);
        const tangent = curve.getTangentAt(i/count);
        return (width, y) => [p.x + tangent.z*width, p.y+y, p.z-tangent.x*width];
    });
    const edge = (u, w, y) => samples[Math.round(u*count)%count](w,y);
    const border = (w,y,r,color,finish) =>
        tube(tub, samples.filter((_,i) => i%3 === 0).map(pt => pt(w,y)),r,color,finish,count,true,8);
    const band = (y, h, w, extrude, color, finish) => {
        const shape = surface(count,1, (u,v)=>edge(u,w+v*extrude,y+v*h));
        solid(tub,shape,color,undefined,undefined,undefined,finish);
    };
    const gold = 0xba7838, china = 0xfff1d9;
    band(.012,.04,.018,0,0xc19968,'brass');
    band(.051,.039,.014,-.027,china,'porcelain');
    border(.018,.016,.009,0x65442f,'bronze');
    border(.016,.057,.009,gold,'gilt');
    band(.516,.06,.008,.02,china,'porcelain');
    band(.576,.002,.028,-.12,china,'porcelain');
    border(.011,.521,.009,gold,'gilt');
    border(.022,.545,.004,0xaf8053,'brass');
    border(.027,.576,.008,0xddad60,'gilt');
    border(-.091,.576,.007,0x946331,'bronze');
    band(.538,.037,-.089,.002,0xe8eff1,'porcelain');
    group(tub,'GreenhousePorcelainRim',edge(.75,-.032,.578));

    // 淡蓝侧壁是一层带水纹的玻璃。纹理扰动法线，让窗格反射沿曲面移动，内外两层分别保留透光。
    const sheet = pbr.liquid('GreenhouseTubGlass',clock,`
        float u = vFlow.x*6.283185;
        float y = vFlow.y;
        float warp = sin(89.*u+sin(t+.16*y))+.64*sin(65.*y+t);
        float catchLight = pow(.5+.5*cos(31.*u+sin(3.*u)+y*.17+.041*warp),12.);
        float caustic = pow(.5+.5*cos(79.*u+sin(26.*y+t)+cos(17.*u-2.*y+t)),5.)*pow(1.-y,4.);
        vec3 vertical = mat3(viewMatrix)*vec3(0.,1.,0.);
        normal = normalize(normal + .011*warp*cross(normal,vertical) + .005*sin(64.*y+t)*vertical);
        float edge = pow(1.-saturate(dot(normal,normalize(vViewPosition))),3.);
        diffuseColor.rgb = mix(vec3(.048,.359,.468),vec3(.234,.712,.809),pow(1.-y,2.));
        diffuseColor.rgb += vec3(.37,.48,.51)*(.53*catchLight+.87*caustic+.42*pow(y,18.));
        diffuseColor.a = (gl_FrontFacing ? .804 : .48) + .15*edge;
    `,{ ior:1.51, roughness:.143, envMapIntensity:1.14 });
    const glass = mesh(tub,surface(count,2, (u,v) => edge(u,-.01 + v*.019,.075+v*.455)), sheet);
    glass.name = 'GreenhouseCurvedGlass';
    glass.renderOrder = 4;

    const hit = impact.clone().sub(tub.position);
    const inner = samples.map(pt => pt(-.077,impact.y));
    const waterShape = new T.Shape(inner.map(([x,,z]) => new T.Vector2(x,-z)));
    const waterGeometry = new T.ShapeGeometry(waterShape);
    // 水面与落水点共用局部坐标。波峰改变粗糙度与反射方向，环形波随离开水柱而减弱。
    const waveCenter = new T.Vector2(hit.x,-hit.z);
    const waterMaterial = pbr.liquid('GreenhousePool',clock,`
        vec2 p = vRoom.xy;
        vec2 delta = p-waveCenter;
        float r = length(delta);
        float ripples = sin(128.*r-t*7.2)*exp(-8.2*r);
        vec2 q = p*11.;
        q += .23*sin(q.yx*3.+t*.5)+.16*sin(q*5.-t*.6);
        vec2 slope = .034*sin(q*2.3+sin(q.yx+t)) + .26*ripples*delta/max(.001,r);
        normal = normalize(normal+mat3(viewMatrix)*vec3(slope.x,0.,-slope.y));
        float lace = abs(sin(q.x+sin(q.y*2.+t))+cos(q.y*1.32+cos(q.x+t*.66)));
        float sky = pow(.5+.5*sin(q.x*1.7+1.8*sin(q.y+q.x)+.44*sin(q.x*.2+t)),4.);
        roughnessFactor += .18*abs(ripples);
        vec3 water = mix(vec3(.082,.40,.51),vec3(.32,.74,.76),sky);
        diffuseColor.rgb = water+.14*(1.-smoothstep(0.,.2,lace))+.33*ripples+exp(-18.*r);
    `,{ opacity:.84, roughness:.13, envMapIntensity:.68, forceSinglePass:true },waveCenter);
    const pool = mesh(tub,waterGeometry,waterMaterial,[0,hit.y,0],[-Math.PI/2,0,0]);
    pool.name = 'GreenhouseWaterSurface';
    pool.renderOrder = 3;
    const lining = pbr.material('GreenhouseLining',{
        physical:false, options:{ color:0xa2e4df, side:T.FrontSide, roughness:.28 }
    });
    mesh(tub,waterGeometry,lining,[0,-.201,0],[-Math.PI/2,0,0]).name = 'GreenhouseTubFloor';

    // 依据轮廓内的水平截线测试花瓣，避免落到瓷沿外。水面花瓣和水下花瓣分层。
    const inside = (x,z) => {
        let hits = 0;
        for (let i=0, j=inner.length-1;i<inner.length;j=i++) {
            const [ax,,az] = inner[i], [bx,,bz] = inner[j];
            if ((az>z)!==(bz>z) && x<(bx-ax)*(z-az)/(bz-az)+ax) ++hits;
        }
        return hits%2 === 1;
    };
    const pink = [0xec7988,0xfabac5,0xd04563,0xffd8d0,0xe0697d];
    for (let i=0; i<410; i++) {
        const x = (rand()-.5)*2.28, z = (rand()-.5)*2.72-.29;
        if (!inside(x,z)) continue;
        const y = i%3 ? rand()*.39-.16 : .268;
        orb(tub,[x,y,z],[.017 + .019*rand(),.007,.017],pink[i%5],'matte',[y>.26?0:rand(),rand()*6,rand()*.52]);
    }
    // 水面绕 X 轴转过负九十度，因此只有着色器二维坐标需要反转 Z。
    // 细小水花沿水柱四周分布，使用与玻璃水滴一样的折射率及独立的实例批次。
    const splash = new T.InstancedMesh(new T.SphereGeometry(1,7,4),pbr.droplets(.43),52);
    splash.name = 'GreenhouseSplash';
    splash.position.copy(hit);
    splash.receiveShadow = true;
    splash.renderOrder = 6;
    const drop = new T.Matrix4();
    for (let i=0;i<splash.count;++i) {
        const angle = rand()*kit.TAU, radius = .042+.043*rand();
        const size = .003+.006*rand();
        const h = rand()**2*.034;
        drop.makeScale(size,size*(.8+12*h),size).setPosition(radius*Math.cos(angle),h,radius*Math.sin(angle));
        splash.setMatrixAt(i,drop);
    }
    tub.add(splash);
}

function plumbing(kit, impact) {
    const { T, root, rod, tube, cylinder, orb, ring, lathe, pbr, clock, mesh, solid } = kit;
    const brass = 0xb77331, trim = 0xe6b66b, bronze = 0x875431;
    const spout = [[1.55,.02,-1.99],[1.55,.59,-1.99],[1.56,.77,-1.96],[1.63,.84,-1.91],[1.73,.82,-1.82],[1.75,.78,-1.76]];
    // 近拍时连续的弯管法线让窗格高光沿龙头转弯。纵向金边在出水口前收进管壁。
    tube(root,spout,.051,brass,'brass',48,false,24);
    tube(root,spout.map(([x,y,z],i)=>[x,y,z+(i<4 ? .046 : 0)]),.012,trim,'gilt',36);
    // 出水口用折回内壁的圆角金属压圈，轴线与水柱起点重合，避免近距离看到管壁开口。
    const ferrule = [[.048,-.024],[.053,-.024],[.055,-.021],[.055,-.018],[.053,-.016],
        [.053,.008],[.055,.010],[.055,.014],[.052,.017],[.039,.017],[.039,.008]];
    const axis = new T.Vector3(.013,-.027,.034).normalize();
    const alignment = new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),axis);
    const lip = new T.LatheGeometry(ferrule.map(pt=>new T.Vector2(...pt)),32);
    solid(root,lip,trim,spout.at(-1),undefined,alignment,'gilt');
    cylinder(root,[1.55,.602,-1.99],.074,.085,.044,trim,'gilt',32);
    ring(root,[1.55,.622,-1.99],.073,.004,brass,'bronze');
    const stream = new T.CatmullRomCurve3([
        new T.Vector3(...spout.at(-1)), new T.Vector3(1.763,.753,-1.726),
        new T.Vector3(impact.x,.67,impact.z-.022),impact
    ]);
    const flow = pbr.liquid('GreenhouseWaterJet',clock,`
        float around = 6.283185*vFlow.y;
        float travel = 28.*vFlow.x-12.*t;
        float strand = pow(.5+.5*cos(10.*around+.77*sin(4.*vFlow.x-t*5.)),3.);
        float spark = pow(.5+.5*cos(travel+sin(3.*around+t)),5.);
        vec3 axis = mat3(viewMatrix)*vec3(0.,1.,0.);
        normal = normalize(normal+.083*(strand-.32)*cross(normal,axis)+.023*sin(travel)*axis);
        diffuseColor.rgb = vec3(.28,.627,.696)+.57*strand+.21*spark;
        diffuseColor.a = (.37+strand*.46)*(1.-smoothstep(.91,1.,vFlow.x));
    `,{ roughness:.17 });
    const jet = mesh(root,new T.TubeGeometry(stream,18,.043,18),flow);
    jet.name = 'GreenhouseWaterStream';
    jet.renderOrder = 5;

    // 黄铜手持花洒与顶喷，管线沿浴缸后缘布置。
    tube(root,[[2.25,.04,-1.36],[2.25,1.59,-1.36],[2.25,1.73,-1.35],[2.16,1.775,-1.34],
        [1.98,1.775,-1.34],[1.95,1.736,-1.34],[1.95,1.68,-1.34]],.017,brass,'brass',42,false,10);
    lathe(root,[1.95,1.612,-1.34],[[.11,0],[.112,.018],[.096,.042],[.039,.064],[.017,.08]],brass,'brass');
    ring(root,[1.95,1.626,-1.34],.112,.008,trim,'gilt');
    cylinder(root,[1.95,1.615,-1.34],.108,.108,.008,bronze,'bronze');
    rod(root,[2.15,.703,-1.36],[2.35,.703,-1.36],.022,trim,'gilt');
    for (const x of [2.156,2.344]) {
        rod(root,[x,.703,-1.36],[x,.75,-1.319],.013,bronze,'bronze');
        orb(root,[x,.746,-1.319],.025,trim,'gilt');
        rod(root,[x-.042,.75,-1.319],[x+.042,.75,-1.319],.009,brass,'brass');
    }
    for (const y of [.612,.704,.809,1.226,1.676]) cylinder(root,[2.25,y,-1.36],.029,.03,.048,trim,'gilt');
    tube(root,[[2.24,.714,-1.36],[2.324,.69,-1.16],[2.31,.511,-1.097],[2.197,.52,-1.18],
        [2.177,.67,-1.26],[2.236,1.06,-1.304]],.0095,bronze,'bronze',39);
    rod(root,[2.236,1.06,-1.304],[2.314,1.32,-1.305],.017,trim,'gilt');
    orb(root,[2.314,1.32,-1.305],[.039,.061,.018],brass,'brass',[0,-.58,-.32]);
}

export function buildBath(kit) {
    const impact = new kit.T.Vector3(1.77,.547,-1.68);
    basin(kit,impact);
    plumbing(kit,impact);
    linen(kit);
    bathMat(kit);
}

// 折叠毛巾用连续曲面跨过横杆。衣领、腰带、袖口与布料分开建模，侧视时保留体积。
function linen(kit) {
    const { root, group, surface, solid, rod, tube, orb, cylinder, TAU } = kit;
    const brass = 0xab6a32, silk = 0xffc4b0, piping = 0xf5ad98;
    const stand = group(root,'GreenhouseLinenStand',[2.502,0,.357],-1.079);
    for (const x of [-.405,.405]) {
        rod(stand,[x,.01,0],[x,1.47,0],.013,brass,'brass');
        cylinder(stand,[x,.029,0],.05,.083,.038,brass,'brass');
        orb(stand,[x,1.476,0],.032,0xe3aa62,'gilt');
        for (const y of [.533,1.029,1.43]) cylinder(stand,[x,y,0],.023,.023,.049,brass,'brass');
    }
    for (const y of [.58,1,1.43]) rod(stand,[-.405,y,0],[.405,y,0],.013,brass,'brass');
    for (let i=0; i<2; ++i) {
        // 中间六排顶点绕横杆形成半圆，两侧从切点垂下。靠杆心的褶皱较小，保留布与金属的间隙。
        const y = 1.43-i*.43;
        const fold = (u,v) => {
            const side = 1-2*v, offset = Math.abs(side);
            const a = Math.min(1,offset/.2)*Math.PI/2;
            const drop = Math.max(0,(offset-.2)/.8);
            const d = (.011*Math.sin(u*22+v*2)+.007*Math.sin(u*46))*(.2+.8*drop);
            const edge = (v<.065 || (v>.924 && v<.962)) ? .66 : 1.;
            const height = y+.026*Math.cos(a)-drop*(.268+.011*Math.cos(u*6));
            const z = Math.sign(side)*(.026*Math.sin(a)+.013*drop)+d;
            return [.194+(u-.5)*.318,height,z,edge,edge,edge];
        };
        solid(stand,surface(24,30,fold),0xfff2de,undefined,undefined,undefined,'cotton');
    }
    const robe = group(stand,'GreenhouseWrap',[-.17,0,.098],.38);
    tube(robe,[[0,1.36,0],[0,1.405,-.088],[0,1.462,-.098],[0,1.451,-.127],[0,1.425,-.131]],.006,brass,'brass');
    tube(robe,[[-.175,1.274,0],[-.03,1.34,0],[0,1.343,0],[.16,1.265,0]],.012,0x723b29,'wood');
    const fabric = (u,v) => {
        const a = (u-.5)*TAU*.98;
        const belt = Math.exp(-Math.pow((v-.54)*9,2));
        const width = .169-v*.046-.041*belt;
        const fold = .008*Math.cos(a*13+v*2)+.006*Math.cos(a*5-v*2);
        return [Math.sin(a)*(width+fold),.635+v*.698+.009*Math.sin(a*7),-Math.cos(a)*(.088-.029*belt+fold)];
    };
    solid(robe,surface(80,24,fabric),silk,undefined,undefined,undefined,'silk');
    for (const sign of [-1,1]) {
        solid(robe,surface(24,8,(u,v)=>{
            const a=TAU*u, r=.067+.016*v+.007*Math.sin(a*6);
            return [sign*(.105+.109*v)+Math.sin(a)*r,1.289-v*.395+.033*Math.sin(a),Math.cos(a)*r+.037*v];
        }),0xf8b39f,undefined,undefined,undefined,'silk');
        const neck = [[sign*.052,1.333,.078],[sign*.075,1.292,.099],[sign*.032,1.157,.10],
            [-sign*.032,1.035,.082],[-sign*.048,.998,.062]];
        tube(robe,neck,.019,piping,'silk',18);
        tube(robe,neck.map(([x,y,z])=>[x,y,z+.018]),.0045,0xffddc8,'silk');
        tube(robe,[[.03,1,.069],[sign*.067,1.04,.11],[sign*.08,.998,.134],
            [sign*.032,.988,.11],[sign*.061,.793,.122]],.014,piping,'silk');
    }
    solid(robe,surface(48,2,(u,v) => [.119*Math.cos(TAU*u),.988+.044*v,.087*Math.sin(TAU*u)]),0xdb907e,undefined,undefined,undefined,'silk');
    tube(robe,[[.016,.988,.067],[.012,.859,.106],[.018,.633,.104]],.006,0xe5a18d,'silk');
}

function bathMat(kit) {
    const { root, group, solid, tube, rod } = kit;
    // 低矮的绗缝浴垫。用圆角轮廓而非与拼石共面的贴图，避免斜视闪烁。
    const rug = group(root,'GreenhouseBathMat',[1.367,.008,-.275],-.78);
    const shape = new kit.T.Shape();
    const w=.443, h=.204, r=.06;
    shape.moveTo(-w+r,-h);
    shape.lineTo(w-r,-h); shape.quadraticCurveTo(w,-h,w,-h+r);
    shape.lineTo(w,h-r); shape.quadraticCurveTo(w,h,w-r,h);
    shape.lineTo(-w+r,h); shape.quadraticCurveTo(-w,h,-w,h-r);
    shape.lineTo(-w,-h+r); shape.quadraticCurveTo(-w,-h,-w+r,-h);
    const cloth = new kit.T.ExtrudeGeometry(shape,{ depth:.01,bevelThickness:.005,bevelSize:.007,bevelSegments:2 });
    solid(rug,cloth,0xebad9e,undefined,undefined,[-Math.PI/2,0,0],'cotton');
    tube(rug,shape.getPoints(6).slice(0,-1).map(p=>[p.x*.959,.015,p.y*.91]),.004,0xd99485,'cotton',64,true);
    for (let i=0;i<36;++i) for (const side of [-1,1]) {
        const z = (i-18)*.0088;
        rod(rug,[w*side,.011,z],[(w+.018+.006*Math.cos(i*3))*side,.006,z],.003,0xf5c2ae,'cotton',5);
    }
}
