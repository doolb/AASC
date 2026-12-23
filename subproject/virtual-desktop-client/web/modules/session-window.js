// 画中画复用当前 video。浏览器可能在系统菜单或页外关闭，实际状态只按系统事件和当前元素判定。
function setupSessionWindow(){
  const button=byId('pictureMode'),video=byId('video');
  let revision=0,pending=false;
  const showing=()=>document.pictureInPictureElement===video;
  const active=()=>pending||showing();
  const paint=()=>{
    button.textContent=showing()?'退出小窗':'小窗';
    button.setAttribute('aria-pressed',String(showing()));button.disabled=pending;
  };
  async function exit(){
    revision++;pending=false;
    if(showing()){
      try{await document.exitPictureInPicture();}
      catch{if(showing())status('请从系统小窗返回');}
    }
    paint();
  }
  button.onclick=async()=>{
    if(pending)return;
    if(showing()){await exit();return;}
    if(!ready||!nativeVideo||video.readyState<2||!video.videoWidth){status('画面就绪后可开启小窗');return;}
    if(!document.pictureInPictureEnabled||typeof video.requestPictureInPicture!=='function'){
      status('当前浏览器未提供画中画');return;
    }
    release();clip.invalidate();const attempt=++revision,owner=socket;pending=true;paint();
    try{
      await video.requestPictureInPicture();
      if(owner!==socket||!ready||!nativeVideo||attempt!==revision){if(showing())await exit();return;}
      status('小窗仅观看，返回原窗口后可继续操作');
    }catch{if(attempt===revision)status('浏览器未允许开启小窗，视频继续播放');}
    finally{if(attempt===revision){pending=false;paint();}}
  };
  video.addEventListener('enterpictureinpicture',()=>{release();clip.invalidate();paint();});
  video.addEventListener('leavepictureinpicture',()=>{release();clip.invalidate();paint();});
  return {active,exit};
}
