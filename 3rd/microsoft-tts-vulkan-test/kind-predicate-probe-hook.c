typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;static volatile LONG started;
typedef int (__cdecl *PredFn)(void *,void *,void *);
typedef struct {unsigned kind,pad;uintptr_t value;} PVar;
static void run_predicate_probe(void){
 InterlockedIncrement(&kind_predicate_calls);int failed=0;char dir[2048],filename[2200];DWORD n=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
 if(!n||n>=sizeof(dir))failed=1;
 FILE *f=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\predicate-probe.txt",dir);f=fopen(filename,"wb");if(!f)failed=1;}
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
 wchar_t generated[161][4];const wchar_t *values[167];unsigned used=0;const wchar_t alphabet[]={L'a',L'b',L' ',L'/',L'*'};
 generated[0][0]=0;values[used]=generated[used];used++;
 for(unsigned length=1;length<=3;length++){unsigned total=1;for(unsigned k=0;k<length;k++)total*=5;
   for(unsigned x=0;x<total;x++){unsigned value=x;for(unsigned k=0;k<length;k++){generated[used][k]=alphabet[value%5];value/=5;}generated[used][length]=0;values[used]=generated[used];used++;}}
 const wchar_t *extra[]={L"A",L"Ab",L"ABC",L"aB",L"B",L"\u4e2d",L"\u4e2d\u6587",L"\u7532\u6587",L"\u4e59\u6587",L"\u00e9",L"\u00c9"};for(unsigned k=0;k<11;k++)values[used++]=extra[k];
 const unsigned ops[]={6,7,8,9,10,11,12,13,14,15,20,21};const unsigned addresses[]={0x12dd90,0x12ddf0,0x12de50,0x12dec0,0x12df50,0x12e050,0x12e0b0,0x12e180,0x12e210,0x12e2b0,0x12dff0,0x12e110};
 unsigned char data[2048]={0};uintptr_t wrapper[3]={(uintptr_t)data,0,0};PVar input={1,0,0};unsigned char record[16]={0};*(unsigned *)record=1;*(unsigned *)(record+4)=16;
 if(f&&!failed){
   fprintf(f,"strings=%zu operators=%zu numbers=5\n",sizeof(values)/sizeof(values[0]),sizeof(ops)/sizeof(ops[0]));
   for(unsigned op=0;op<sizeof(ops)/sizeof(ops[0])&&!failed;op++)for(unsigned i=0;i<sizeof(values)/sizeof(values[0])&&!failed;i++)for(unsigned j=0;j<sizeof(values)/sizeof(values[0]);j++){
     size_t len=wcslen(values[j]);*(unsigned short *)(data+16)=(unsigned short)len;memcpy(data+18,values[j],len*2);input.value=(uintptr_t)values[i];
     int result=((PredFn)((char *)module+addresses[op]))(wrapper,&input,record);if(fprintf(f,"%u %u %u %d\n",ops[op],i,j,result)<0)failed=1;
   }
   const int numbers[]={(-2147483647-1),-1,0,1,2147483647};input.kind=0;*(unsigned *)record=0;
   for(unsigned op=1;op<=5;op++)for(unsigned i=0;i<5;i++)for(unsigned j=0;j<5;j++){input.value=(uintptr_t)(unsigned)numbers[i];*(int *)(record+4)=numbers[j];int result=((PredFn)((char *)module+0x12dcb0+(op-1)*16))(wrapper,&input,record);if(fprintf(f,"%u %u %u %d\n",op,i,j,result)<0)failed=1;}
 }
 if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}if(failed)InterlockedIncrement(&kind_predicate_failed);else InterlockedIncrement(&kind_predicate_saved);
}
static int __cdecl trace_kind(void *self,void *resource){InterlockedIncrement(&kind_predicate_active);AcquireSRWLockExclusive(&kind_predicate_lock);if(resource&&InterlockedCompareExchange(&started,1,0)==0)run_predicate_probe();ReleaseSRWLockExclusive(&kind_predicate_lock);int status=original_kind(self,resource);InterlockedDecrement(&kind_predicate_active);return status;}
static int install_kind_predicate_probe(void){
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
 unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;
 unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
 memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;
 unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
 memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
