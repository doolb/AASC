// 在同一个闭合轮廓上分别放样玻璃、瓷沿和黄铜包边。以参考图前后错落的两端确定深度。
function basin(kit) {
    const { T, root, group, mesh, shader, surface, solid, tube, orb, random } = kit;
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
    band(.012,.04,.018,0,0xc19968,.7);
    band(.051,.039,.014,-.027,china,.12);
    border(.018,.016,.009,0x65442f,.44);
    border(.016,.057,.009,gold,.88);
    band(.516,.06,.008,.02,china,.11);
    band(.576,.002,.028,-.12,china,.15);
    border(.011,.521,.009,gold,.78);
    border(.022,.545,.004,0xaf8053,.7);
    border(.027,.576,.008,0xddad60,.91);
    border(-.091,.576,.007,0x946331,.86);
    band(.538,.037,-.089,.002,0xe8eff1,.22);
    group(tub,'GreenhousePorcelainRim',edge(.75,-.032,.578));

    const sheet = shader(`
        float gleam(float x, float k) {
            return pow(.5+.5*cos(x),k);
        }
        vec4 paint() {
            vec3 n = normalize(vN);
            float f = pow(1.-abs(dot(n,normalize(vEye))),2.);
            float u = vUv.x*6.283185;
            float y = vUv.y;
            float warp = .041*sin(89.*u+sin(t+.16*y))+.025*sin(65.*y+t);
            float pane = gleam(31.*u+sin(u*3.)+y*.17+warp,18.);
            float fine = gleam(31.*u+sin(u*3.)+y*.17+.52+warp,115.);
            float flare = gleam(13.*u+.35*y,2.);
            float caustic = gleam(79.*u+sin(26.*y+t)+cos(17.*u-2.*y+t),5.)*pow(1.-y,4.);
            vec3 aqua = mix(vec3(.033,.31,.395),vec3(.23,.755,.853),pow(1.-y,2.));
            aqua += vec3(.28,.24,.21)*(pane+.63*fine+.32*flare+.65*f);
            aqua += vec3(.51,.55,.62)*(caustic+pow(y,18.)*.46);
            return vec4(aqua, gl_FrontFacing ? .83 : .52);
        }`, {}, { transparent: true, depthWrite:false, lightResponse:.44 });
    const glass = mesh(tub,surface(count,2, (u,v) => edge(u,-.01 + v*.019,.075+v*.455)), sheet);
    glass.name = 'GreenhouseCurvedGlass';
    glass.renderOrder = 4;

    const inner = samples.map(pt => pt(-.077,.547));
    const waterShape = new T.Shape(inner.map(([x,,z]) => new T.Vector2(x,-z)));
    const waterGeometry = new T.ShapeGeometry(waterShape);
    const waterMaterial = shader(`
        vec4 paint() {
            vec2 p=vP.xy;
            vec2 delta=p-vec2(.45,.41);
            float r=length(delta);
            float ripples=sin(128.*r-t*7.2)*exp(-8.2*r);
            vec2 q=p*11.;
            q+=.23*sin(q.yx*3.+t*.5)+.16*sin(q*5.-t*.6);
            float lace=abs(sin(q.x+sin(q.y*2.+t))+cos(q.y*1.32+cos(q.x+t*.66)));
            float sky=pow(.5+.5*sin(q.x*1.7+1.8*sin(q.y+q.x)+.44*sin(q.x*.2+t)),4.);
            vec3 water=mix(vec3(.128,.492,.58),vec3(.45,.84,.82),sky);
            water+=.17*(1.-smoothstep(.0,.2,lace))+.43*ripples+exp(-18.*r);
            return vec4(water,.81);
        }`, {}, { transparent:true, depthWrite:false, lightResponse:.63 });
    const pool = mesh(tub,waterGeometry,waterMaterial,[0,.262,0],[-Math.PI/2,0,0]);
    pool.name = 'GreenhouseWaterSurface';
    pool.renderOrder = 3;
    mesh(tub,waterGeometry,new T.MeshLambertMaterial({color:0xa4ecdf}),[0,-.201,0],[-Math.PI/2,0,0]);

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
        orb(tub,[x,y,z],[.017 + .019*rand(),.007,.017],pink[i%5],0,[y>.26?0:rand(),rand()*6,rand()*.52]);
    }
    for (let i=0; i<52; i++) {
        const h=rand();
        orb(tub,[.455+(rand()-.5)*.149,.264+h*.054,.4+(rand()-.5)*.13],.003+.006*rand(),0xeafffe,1.18);
    }
}

function plumbing(kit) {
    const { T, root, rod, tube, cylinder, orb, ring, lathe, shader, mesh } = kit;
    const brass = 0xb77331, trim = 0xe6b66b, bronze = 0x875431;
    const spout = [[1.55,.02,-1.99],[1.55,.59,-1.99],[1.56,.77,-1.96],[1.63,.84,-1.91],[1.73,.82,-1.82],[1.75,.78,-1.76]];
    tube(root,spout,.051,brass,.9,26,false,16);
    tube(root,spout.map(([x,y,z])=>[x,y,z+.046]),.012,trim,.87,26);
    cylinder(root,[1.55,.602,-1.99],.074,.085,.044,trim,.95);
    const stream = new T.CatmullRomCurve3([[1.75,.79,-1.76],[1.765,.76,-1.73],[1.77,.67,-1.702],[1.77,.52,-1.68]]
        .map(pt=>new T.Vector3(...pt)));
    const flow = shader(`
        vec4 paint(){
            float strand = pow(.5+.5*cos(64.*vUv.y+sin(6.*vUv.x-t*10.)),2.);
            float f = pow(1.-abs(dot(normalize(vN),normalize(vEye))),1.8);
            float spark = pow(.5+.5*cos(71.*vUv.x-17.*t+vUv.y*30.),4.);
            return vec4(vec3(.39,.74,.75)+.44*strand+.51*f+.24*spark,.52+strand*.38);
        }`, {}, { transparent:true,depthWrite:false,lightResponse:.48 });
    mesh(root,new T.TubeGeometry(stream,18,.043,18),flow).renderOrder = 5;

    kit.cutaway.obstacle(2.15,-1.34,.45, () => {
        // 黄铜手持花洒与顶喷，管线沿浴缸后缘布置。
        tube(root,[[2.25,.04,-1.36],[2.25,1.59,-1.36],[2.25,1.73,-1.35],[2.16,1.775,-1.34],
            [1.98,1.775,-1.34],[1.95,1.736,-1.34],[1.95,1.68,-1.34]],.017,brass,.96,42,false,10);
        lathe(root,[1.95,1.612,-1.34],[[.11,0],[.112,.018],[.096,.042],[.039,.064],[.017,.08]],brass,.91);
        ring(root,[1.95,1.626,-1.34],.112,.008,trim,.93);
        cylinder(root,[1.95,1.615,-1.34],.108,.108,.008,bronze,.67);
        rod(root,[2.15,.703,-1.36],[2.35,.703,-1.36],.022,trim,.79);
        for (const x of [2.156,2.344]) {
            rod(root,[x,.703,-1.36],[x,.75,-1.319],.013,bronze,.91);
            orb(root,[x,.746,-1.319],.025,trim,.88);
            rod(root,[x-.042,.75,-1.319],[x+.042,.75,-1.319],.009,brass,.83);
        }
        for (const y of [.612,.704,.809,1.226,1.676]) cylinder(root,[2.25,y,-1.36],.029,.03,.048,trim,.88);
        tube(root,[[2.24,.714,-1.36],[2.324,.69,-1.16],[2.31,.511,-1.097],[2.197,.52,-1.18],
            [2.177,.67,-1.26],[2.236,1.06,-1.304]],.0095,bronze,.78,39);
        rod(root,[2.236,1.06,-1.304],[2.314,1.32,-1.305],.017,trim,.77);
        orb(root,[2.314,1.32,-1.305],[.039,.061,.018],brass,.89,[0,-.58,-.32]);
    });
}

export function buildBath(kit) {
    basin(kit);
    plumbing(kit);
    kit.cutaway.obstacle(2.502,.357,.57, () => {
        linen(kit);
    });
    bathMat(kit);
}

// 折叠毛巾用连续曲面跨过横杆。衣领、腰带、袖口与布料分开建模，侧视时保留体积。
function linen(kit) {
    const { root, group, surface, solid, rod, tube, orb, cylinder, TAU } = kit;
    const brass = 0xab6a32, silk = 0xffc4b0, piping = 0xf5ad98;
    const stand = group(root,'GreenhouseLinenStand',[2.502,0,.357],-1.079);
    for (const x of [-.405,.405]) {
        rod(stand,[x,.01,0],[x,1.47,0],.013,brass,.91);
        cylinder(stand,[x,.029,0],.05,.083,.038,brass,.8);
        orb(stand,[x,1.476,0],.032,0xe3aa62,.92);
        for (const y of [.533,1.029,1.43]) cylinder(stand,[x,y,0],.023,.023,.049,brass,.78);
    }
    for (const y of [.58,1,1.43]) rod(stand,[-.405,y,0],[.405,y,0],.013,brass,.94);
    for (let i=0; i<2; ++i) {
        const y = 1.421-i*.43;
        const fold = (u,v) => {
            const a = v*Math.PI;
            const d = .011*Math.sin(u*22.+v*2)+.007*Math.sin(u*46);
            const edge = (v<.065 || (v>.924 && v<.962)) ? .66 : 1.;
            return [.194+(u-.5)*.318, y+.031-(.29+.011*Math.cos(u*6))*Math.abs(Math.cos(a)),
                .039*Math.cos(a)+d, edge, edge, edge];
        };
        solid(stand,surface(24,30,fold),0xfff2de);
    }
    const robe = group(stand,'GreenhouseWrap',[-.17,0,.098],.38);
    tube(robe,[[0,1.36,0],[0,1.405,-.088],[0,1.462,-.098],[0,1.451,-.127],[0,1.425,-.131]],.006,brass,.93);
    tube(robe,[[-.175,1.274,0],[-.03,1.34,0],[0,1.343,0],[.16,1.265,0]],.012,0x723b29,.27);
    const fabric = (u,v) => {
        const a = (u-.5)*TAU*.98;
        const belt = Math.exp(-Math.pow((v-.54)*9,2));
        const width = .169-v*.046-.041*belt;
        const fold = .008*Math.cos(a*13+v*2)+.006*Math.cos(a*5-v*2);
        return [Math.sin(a)*(width+fold),.635+v*.698+.009*Math.sin(a*7),-Math.cos(a)*(.088-.029*belt+fold)];
    };
    solid(robe,surface(80,24,fabric),silk);
    for (const sign of [-1,1]) {
        solid(robe,surface(24,8,(u,v)=>{
            const a=TAU*u, r=.067+.016*v+.007*Math.sin(a*6);
            return [sign*(.105+.109*v)+Math.sin(a)*r,1.289-v*.395+.033*Math.sin(a),Math.cos(a)*r+.037*v];
        }),0xf8b39f);
        const neck = [[sign*.052,1.333,.078],[sign*.075,1.292,.099],[sign*.032,1.157,.10],
            [-sign*.032,1.035,.082],[-sign*.048,.998,.062]];
        tube(robe,neck,.019,piping,.08,18);
        tube(robe,neck.map(([x,y,z])=>[x,y,z+.018]),.0045,0xffddc8,.09);
        tube(robe,[[.03,1,.069],[sign*.067,1.04,.11],[sign*.08,.998,.134],
            [sign*.032,.988,.11],[sign*.061,.793,.122]],.014,piping,.03);
    }
    solid(robe,surface(48,2,(u,v) => [.119*Math.cos(TAU*u),.988+.044*v,.087*Math.sin(TAU*u)]),0xdb907e);
    tube(robe,[[.016,.988,.067],[.012,.859,.106],[.018,.633,.104]],.006,0xe5a18d);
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
    solid(rug,cloth,0xebad9e,[0,0,0],[1,1,1],[-Math.PI/2,0,0]);
    tube(rug,shape.getPoints(6).slice(0,-1).map(p=>[p.x*.959,.015,p.y*.91]),.004,0xd99485,.12,64,true);
    for (let i=0;i<36;++i) for (const side of [-1,1]) {
        const z = (i-18)*.0088;
        rod(rug,[w*side,.011,z],[(w+.018+.006*Math.cos(i*3))*side,.006,z],.003,0xf5c2ae,0,5);
    }
}
