// 在隔离的 Wine 进程中调用微软 DLL 的单个自定义算子，观察实际分段输出。
#include "onnxruntime_c_api.h"
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>

static const OrtApi *api;
static void check(OrtStatus *s) {
  if (!s) return;
  fprintf(stderr, "ORT ERROR: %s\n", api->GetErrorMessage(s));
  api->ReleaseStatus(s); exit(1);
}

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  const OrtApiBase *base = OrtGetApiBase();
  api = base->GetApi(15);
  OrtEnv *env = NULL; OrtSessionOptions *opts = NULL; OrtSession *sess = NULL;
  OrtMemoryInfo *memory = NULL;
  check(api->CreateEnv(ORT_LOGGING_LEVEL_WARNING,"custom-probe",&env));
  check(api->CreateSessionOptions(&opts));
  check(api->SetIntraOpNumThreads(opts,1));
  // 通过微软 DLL 的 ORT 标准注册入口加载算子；不连接或修改现有服务。
  HMODULE module=LoadLibraryA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  if (!module) { fprintf(stderr,"LoadLibrary error %lu\n", GetLastError()); return 3; }
  typedef OrtStatus *(*RegisterFn)(OrtSessionOptions *, const OrtApiBase *);
  union { FARPROC raw; RegisterFn typed; } reg;
  reg.raw = GetProcAddress(module,"RegisterCustomOps");
  if (!reg.typed) { fprintf(stderr,"RegisterCustomOps missing\n"); return 4; }
  check(reg.typed(opts,base));
  FILE *f=fopen(argv[1],"rb"); if (!f) { perror("model"); return 5; }
  fseek(f,0,SEEK_END); long size=ftell(f); rewind(f);
  void *bytes=malloc((size_t)size); if (!bytes || fread(bytes,1,(size_t)size,f)!=(size_t)size) return 6;
  fclose(f); check(api->CreateSessionFromArray(env,bytes,(size_t)size,opts,&sess)); free(bytes);
  check(api->CreateCpuMemoryInfo(OrtArenaAllocator,OrtMemTypeDefault,&memory));
  const char *names_ctrl[]={"x","control"}, *names_add[]={"x","y"}, *out_names[]={"out"};
  const int add = strncmp(argv[2],"add",3)==0;
  const int unequal = strcmp(argv[2],"add-unequal")==0;
  const int broadcast = strcmp(argv[2],"add-broadcast")==0;
  const int axis1 = strcmp(argv[2],"add-axis1")==0;
  const int bias_case = strcmp(argv[2],"add-bias")==0;
  int second_offset=0;
  const int single = strcmp(argv[2],"single")==0;
  const int reset = strcmp(argv[2],"reset")==0;
  // 使用可手算的连续输入，分别覆盖首段、中段、末段以及重新开始。
  for (int step=0; step<(single?1:reset?4:3); ++step) {
    float input[12], second[5];
    int nsecond = broadcast ? 1 : bias_case ? 3 : (unequal || axis1) ? (step==0?3:step==1?5:4) : 4;
    int ninput = bias_case ? 12 : 4;
    for (int i=0;i<ninput;++i) input[i]=(float)(1+ninput*step+i);
    for (int i=0;i<nsecond;++i) second[i]=(float)(101+(bias_case?0:second_offset)+i);
    second_offset+=nsecond;
    int64_t dims[]={1,axis1||bias_case?4:1,axis1?1:bias_case?3:4};
    int64_t second_dims[]={1,axis1?nsecond:1,axis1?1:nsecond}, bias_dims[]={3}, ctrl_dim[]={1}, control=single?2:step%3;
    OrtValue *in[2]={NULL,NULL}, *out[1]={NULL};
    check(api->CreateTensorWithDataAsOrtValue(memory,input,(size_t)ninput*sizeof(float),dims,3,ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT,&in[0]));
    check(api->CreateTensorWithDataAsOrtValue(memory,add?(void *)second:(void *)&control,add?(size_t)nsecond*sizeof(float):sizeof(control),
      add?(bias_case?bias_dims:second_dims):ctrl_dim,add?(bias_case?1:3):1,add?ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT:ONNX_TENSOR_ELEMENT_DATA_TYPE_INT64,&in[1]));
    check(api->Run(sess,NULL,add?names_add:names_ctrl,(const OrtValue* const*)in,2,out_names,1,out));
    OrtTensorTypeAndShapeInfo *info=NULL;size_t n=0,rank=0;float *data=NULL; int64_t odims[8]={0};
    check(api->GetTensorTypeAndShape(out[0],&info));check(api->GetTensorShapeElementCount(info,&n));
    check(api->GetDimensionsCount(info,&rank));if(rank>8)return 7;check(api->GetDimensions(info,odims,rank));
    check(api->GetTensorMutableData(out[0],(void **)&data));
    printf("step=%d shape=",step);for(size_t i=0;i<rank;++i)printf("%s%lld",i?",":"",(long long)odims[i]);
    printf(" values=");for(size_t i=0;i<n && i<100;++i)printf("%s%.5f",i?",":"",data[i]);printf("\n");fflush(stdout);
    api->ReleaseTensorTypeAndShapeInfo(info);api->ReleaseValue(in[0]);api->ReleaseValue(in[1]);api->ReleaseValue(out[0]);
  }
  api->ReleaseMemoryInfo(memory);api->ReleaseSession(sess);api->ReleaseSessionOptions(opts);api->ReleaseEnv(env);
  FreeLibrary(module);return 0;
}
