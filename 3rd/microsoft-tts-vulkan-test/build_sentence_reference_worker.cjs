// 仅编译隔离参考worker：提前初始化已确认的代理入口，不改生产worker或独立CPU运行时。
const fs=require('node:fs');const path=require('node:path');const {spawnSync}=require('node:child_process');
module.exports=function buildSentenceReferenceWorker(directory,source,{rawSsml=false}={}){
 const sdk=path.resolve(process.env.SDK_ROOT||path.join(source,'wine/runtime/sdk-win41'));
 const input=path.join(source,'wine/worker_tts_windows.cpp'),rawText=fs.readFileSync(input,'utf8'),marker='    SPXSPEECHCONFIGHANDLE hconfig = NULL;';
 if(rawText.split(marker).length!==2)throw new Error('原参考worker初始化结构不符');
 let text=rawText;
 if(rawSsml){
  const ssmlMarker='    std::string ssml = build_ssml(text, voice, speed);';
  if(text.split(ssmlMarker).length!==2)throw new Error('原参考worker SSML构建位置不符');
  text=text.replace(ssmlMarker,'    (void)voice; (void)speed; std::string ssml = text;');
 }
 const bootstrap=`    // 隔离参考专用：在首段预读之前安装代理hook；不修改输入或SDK配置。\n`+
 `    HMODULE reference_embedded = LoadLibraryA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");\n`+
 `    HMODULE reference_ort = LoadLibraryA("Microsoft.CognitiveServices.Speech.extension.onnxruntime.dll");\n`+
 `    union { FARPROC raw; const void *(__cdecl *call)(); } reference_api;\n`+
 `    reference_api.raw = reference_ort ? GetProcAddress(reference_ort, "OrtGetApiBase") : NULL;\n`+
 `    if (!reference_embedded || !reference_api.raw || !reference_api.call()) {\n`+
 `        std::cerr << "reference bootstrap failed\\n"; CoUninitialize(); return 1;\n    }\n\n`;
 const copy=path.join(directory,'sentence-reference-worker.cpp'),output=path.join(directory,'sentence-reference-worker.exe');
 if(fs.existsSync(copy)||fs.existsSync(output))throw new Error('隔离参考worker目标已存在');
 fs.writeFileSync(copy,text.replace(marker,bootstrap+marker));
 const includes=['speech/build/native/include/c_api','speech/build/native/include/cxx_api'],libraries=['speech','embedded','onnx','telemetry'].map(name=>path.join(sdk,name,'build/native/x64/Release'));
 for(const name of [...includes.map(name=>path.join(sdk,name)),...libraries])if(!fs.statSync(name).isDirectory())throw new Error('本机Windows参考SDK构建资源缺失');
 const result=spawnSync('x86_64-w64-mingw32-g++',['-std=c++17','-O2','-Wall','-Wextra',...includes.map(name=>`-I${path.join(sdk,name)}`),...libraries.map(name=>`-L${name}`),copy,'-o',output,
 '-lMicrosoft.CognitiveServices.Speech.core','-lMicrosoft.CognitiveServices.Speech.extension.embedded.tts','-lMicrosoft.CognitiveServices.Speech.extension.onnxruntime','-lMicrosoft.CognitiveServices.Speech.extension.telemetry','-static-libgcc','-static-libstdc++','-lole32','-lwinmm','-lws2_32','-lcrypt32','-lrpcrt4'],{encoding:'utf8',timeout:60000,env:{...process.env,TMPDIR:directory}});
 if(result.status!==0)throw new Error('隔离Windows参考worker编译失败');
 return output;
};
