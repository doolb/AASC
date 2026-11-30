// 步骤卡只解释鼠标操作，不触发纸形生成，也不修改或读取作品存档。
export function initCraneGuide(){
  const steps=[
    ['先压出四方向折痕','拖一角对准斜对角，松手点“压平”，再点“展开上一折”。另一条对角也这样做。随后将两组对边分别对齐、压平、展开。'],
    ['扶住中心，收拢纸角','点“按住”，再点纸的中心交点。抓一个纸角向内拉，让两侧沿已有折痕收拢。松手后“压实底形”，再“松开扶纸”。'],
    ['上层左边折向中线','必要时点“选纸层”，点重叠边并选靠近你的纸瓣。拖上层左下边到竖直中线，看到“边已对齐”后松手、压平、展开上一折。'],
    ['右边同样留痕','把上层右下边拖到中线，压平后展开。两侧各留下一条斜折痕。'],
    ['折下闭合的顶角','把闭合顶角向下拖，让新折线对齐左右两条斜折痕的交点。吸附到交点连线后压平。'],
    ['掀起上层纸袋','选最上层的下角，向上拖过刚才的横折线。两侧会沿预折痕同时内收；接近平放时点“压实纸瓣”。'],
    ['翻面，完成另一半','点“翻面”。同样将左右两边折向中线再展开，然后选下角向上掀开、压实。现在得到鸟基。'],
    ['缩窄四条下边','将左下和右下的外边分别折向中线并压平；翻面重复。这次不展开。重叠边选错时用“选纸层”高亮确认。'],
    ['抽出颈和尾','用“选纸层”分别抓住下方两个细尖，向左上、右上拖开后压平。一次只移动一个细尖。'],
    ['折出头尖','选颈的尖端，向下折一小段。松手后点“折入夹层”，再压平。夹层入口会辅助让开覆盖的纸层。'],
    ['分别展开两翼','选一片宽翼，向下拖开。松手后拖“折角”滑块到约65°，点“保持角度”；翻面后同样展开另一翼。'],
    ['整理与保存','右键拖空白处查看立体形状，滚轮缩放，“居中”找回纸张。每次确认都会自动保存；“撤销”退回一步，展开上一折会保留折痕。']
  ];
  const $=id=>document.getElementById(id);let index=0;
  function render(){const [title,body]=steps[index];$('guideTitle').textContent=(index+1)+' / '+steps.length+' · '+title;$('guideText').textContent=body;$('guidePrevious').disabled=index===0;$('guideNext').disabled=index===steps.length-1}
  $('guideToggle').onclick=()=>{$('craneGuide').hidden=!$('craneGuide').hidden;render()};
  $('guideClose').onclick=()=>{$('craneGuide').hidden=true};
  $('guidePrevious').onclick=()=>{index=Math.max(0,index-1);render()};
  $('guideNext').onclick=()=>{index=Math.min(steps.length-1,index+1);render()};render();
}
