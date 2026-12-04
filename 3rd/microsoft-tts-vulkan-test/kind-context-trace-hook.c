/* 隔离参考：采集原词链和上下文，再对照当前词写回；运行时不依赖DLL。 */
typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;
typedef struct {unsigned type,pad;uintptr_t value;uintptr_t extra;} ContextSlot;
static int __cdecl trace_kind(void *self,void *resource){
 InterlockedIncrement(&kind_context_active);AcquireSRWLockExclusive(&kind_context_lock);LONG number=InterlockedIncrement(&kind_context_calls);int failed=!self||!resource;
 char dir[2048],name[2200];DWORD n=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!n||n>=sizeof(dir))failed=1;
 char *word=self?*(char **)((char *)self+8):NULL;void *list=word?*(void **)(word+0x28):NULL;uintptr_t *node=list?*(uintptr_t **)list:NULL;void *data=resource?*(void **)resource:NULL;if(!word||!list||!data)failed=1;
 void *positions[1024];unsigned count=0;
 FILE *f=NULL;if(!failed){snprintf(name,sizeof(name),"%s\\kind-context-%ld.txt",dir,(long)number);f=fopen(name,"wb");if(!f)failed=1;}
 if(f){
   unsigned index=0;int current=-1;uintptr_t *it=node;while(it&&index<1024){positions[index]=(void *)it[2];if(positions[index]==word)current=(int)index;index++;it=(uintptr_t *)it[0];}
   if(it||current<0)failed=1;
   count=index;
   fprintf(f,"current=%d count=%u model_size=%u default_tag=%u\n",current,index,*(unsigned *)data,(unsigned)*(unsigned short *)((char *)self+0x38));
   it=node;while(it&&!failed){char *w=(char *)it[2];if(!w){failed=1;break;}uintptr_t *v=*(uintptr_t **)w;const wchar_t *text=((const wchar_t *(__cdecl *)(void *))v[0x80/8])(w);unsigned lang=((unsigned (__cdecl *)(void *))v[0x38/8])(w)&0xffffu;
     if(!text){failed=1;break;}unsigned tag=((unsigned (__cdecl *)(void *))v[0x150/8])(w)&0xffffu;
     unsigned start=((unsigned (__cdecl *)(void *))v[0x2a0/8])(w),length=((unsigned (__cdecl *)(void *))v[0x2b0/8])(w);
     uintptr_t *secondary=*(uintptr_t **)(w+8);if(!secondary||!secondary[1]){failed=1;break;}
     unsigned secondary_skip=((int (__cdecl *)(void *))secondary[1])(w+8)!=0;
     /* 仅在原函数会访问时遍历来源链，避免假设每类词均持有来源对象。 */
     unsigned normal_skip=((int (__cdecl *)(void *))v[0x300/8])(w)!=0, span=0, pron_nonempty=0;
     if(!normal_skip&&*(unsigned *)(w+0xb8)!=1){
       char *source=*(char **)(w+0x18),*anchor=*(char **)(w+0x20),*end=NULL;
       if(anchor&&*(void **)(anchor+0x20)){uintptr_t *n=**(uintptr_t ***)(anchor+0x28);if(n)end=(char *)n[2];}
       while(source&&source!=end&&span<1024){span++;char *next=NULL;if(*(void **)(source+0x20)){uintptr_t *n=**(uintptr_t ***)(source+0x28);if(n)next=(char *)n[2];}source=next;}
       if(source&&source!=end)failed=1;
       if(span){const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(w);pron_nonempty=pron&&*pron;}
     }
     const wchar_t *attribute=((const wchar_t *(__cdecl *)(void *))v[0x120/8])(w);
     void *group=((void *(__cdecl *)(void *))v[0x130/8])(w);int group_first=-1;
     if(group){void *first=*(void **)group;group_first=-2;for(unsigned i=0;i<index;i++)if(positions[i]==first){group_first=(int)i;break;}if(group_first<0)failed=1;}
     fprintf(f,"word %u %u %u %u %u %u %d %u %u %u %u ",*(unsigned *)(w+0xb8),*(unsigned *)(w+0x238),lang,tag,start,length,group_first,secondary_skip,normal_skip,span,pron_nonempty);
     if(!attribute)fprintf(f,"-");else if(!*attribute)fprintf(f,"+");else {unsigned j=0;while(j<513&&attribute[j]){fprintf(f,"%04x",(unsigned)attribute[j]);j++;}if(j>=513)failed=1;}
     fprintf(f," ");unsigned z=0;while(z<2048&&text[z]){fprintf(f,"%04x",(unsigned)text[z]);z++;}if(!z||z>=2048)failed=1;fprintf(f,"\n");it=(uintptr_t *)it[0];}
   uintptr_t *v=*(uintptr_t **)self;
   for(unsigned i=0;i<21&&!failed;i++){
     ContextSlot out={0};int status=((int (__cdecl *)(void *,int,void *))v[1])(self,(int)i,&out);
     fprintf(f,"attr %u %d %u ",i,status,out.type);
     if(status<0)fprintf(f,"-");else if(out.type==0)fprintf(f,"%u",(unsigned)out.value);else if(out.type==1){wchar_t *text=(wchar_t *)out.value;if(!text)fprintf(f,"-");else if(!*text)fprintf(f,"+");else {unsigned j=0;while(j<2048&&text[j]){fprintf(f,"%04x",(unsigned)text[j]);j++;}if(j>=2048)failed=1;}}else failed=1;
     fprintf(f,"\n");
   }
 }
 int status=original_kind(self,resource);
 if(f){fprintf(f,"result %d %u %u\n",status,*(unsigned *)(word+0xb8),*(unsigned *)(word+0x238));
   /* 原调用结束后再次读取相同对象，核对分类对其他词的写回。 */
   for(unsigned i=0;i<count;i++){char *w=(char *)positions[i];fprintf(f,"after %u %u %u\n",i,*(unsigned *)(w+0xb8),*(unsigned *)(w+0x238));}
   if(ferror(f))failed=1;
   if(fclose(f))failed=1;
 }
 if(failed)InterlockedIncrement(&kind_context_failed);else InterlockedIncrement(&kind_context_saved);
 ReleaseSRWLockExclusive(&kind_context_lock);InterlockedDecrement(&kind_context_active);return status;
}
static int install_kind_context_trace(void){HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;}
