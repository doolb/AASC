/* 隔离调用原拼读器；输出仅保留在本机捕获目录。 */
static volatile LONG spellout_probe_started;
static void probe_original_spellout(void *self, const wchar_t *token) {
    if(!self || !token || token[0]!=L'A' || wcscmp(token+1,L"/SPELL")!=0 || InterlockedCompareExchange(&spellout_probe_started,1,0)!=0)return;
    int failed=0; HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    void *provider=*(void **)((unsigned char *)self+0x10),*spell=provider?*(void **)((unsigned char *)provider+0x20):NULL;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    FILE *file=NULL;if(!module||!spell||!size||size>=sizeof(directory))failed=1;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\spellout-probe.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        void *table=*(void **)spell; unsigned empty_code=0;
        if(table) {
            unsigned count=*(uint32_t *)((unsigned char *)table+8);
            unsigned char *records=*(unsigned char **)((unsigned char *)table+0x10);
            unsigned char *pool=*(unsigned char **)((unsigned char *)table+0x18);
            if(count<=65535 && records && pool)for(unsigned i=0;i<count;i++) {
                unsigned code=*(uint32_t *)(records+i*20),offset=*(uint32_t *)(records+i*20+12);
                if(code>0 && code<=65535 && *(uint16_t *)(pool+offset)==0){empty_code=code;break;}
            }
        }
        if(!empty_code)failed=1;
        typedef uint32_t (__cdecl *SpellFn)(void *,const wchar_t *,wchar_t *,unsigned);
        SpellFn original=(SpellFn)((uintptr_t)module+0x199ae0);
        if(fprintf(file,"cases=65558\n")<0)failed=1;
        for(unsigned i=0;i<65558&&!failed;i++){
            wchar_t input[202]={0},output[385]={0};unsigned count=1,capacity=385;
            if(i<65536)input[0]=(wchar_t)i;
            else if(i==65536){input[0]=L'A';input[1]=L'I';count=2;}
            else if(i==65537){input[0]=L'A';input[1]=0xffff;input[2]=L'B';count=3;}
            else if(i==65538){input[0]=0xffff;input[1]=L'A';input[2]=0xffff;count=3;}
            else if(i<=65543){input[0]=L'A';capacity=i-65539;}
            else if(i==65544){input[0]=L'W';capacity=1;}
            else if(i<=65547){input[0]=L'A';input[1]=L'I';count=2;capacity=i-65541;}
            else if(i==65548){count=200;for(unsigned j=0;j<count;j++)input[j]=L'A';}
            else if(i==65549){input[0]=L'A';input[1]=(wchar_t)empty_code;input[2]=L'B';count=3;}
            else if(i==65550){input[0]=(wchar_t)empty_code;input[1]=L'A';count=2;}
            else if(i==65551){input[0]=L'A';input[1]=(wchar_t)empty_code;count=2;}
            else if(i==65552){count=26;for(unsigned j=0;j<count;j++)input[j]=(wchar_t)(L'A'+j);}
            else if(i==65553){input[0]=0xffff;capacity=0;}
            else if(i==65554){input[0]=(wchar_t)empty_code;capacity=0;}
            else if(i==65555){input[0]=(wchar_t)empty_code;input[1]=L'A';count=2;capacity=0;}
            else if(i==65556){input[0]=L'A';input[1]=L'I';count=2;capacity=0;}
            else {count=0;capacity=0;}
            input[count]=0;uint32_t status=original(spell,input,output,capacity);unsigned length=0;
            while(length<385&&output[length])length++;
            if(length>=385 || fprintf(file,"case %u %u %u ",i,status,length)<0){failed=1;break;}
            if(!length){if(fprintf(file,"-")<0)failed=1;}else for(unsigned j=0;j<length;j++)if(fprintf(file,"%04x",(unsigned)output[j])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        if(!failed && fprintf(file,"end=65558\n")<0)failed=1;
        if(ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
}
