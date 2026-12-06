/* 外层人工专项隔离参考：连续调用和显式reset分别验收，不触碰原合成上下文。 */
static void run_sentence_scanner_probe(void *self,HMODULE module,const char *directory){
 char input_name[2200],output_name[2200];snprintf(input_name,sizeof(input_name),"%s\\sentence-scanner-input.txt",directory);
 snprintf(output_name,sizeof(output_name),"%s\\sentence-scanner-live-reference.txt",directory);FILE *out=fopen(output_name,"wb");
 if(!out){sentence_special_failed=1;return;}
 snprintf(output_name,sizeof(output_name),"%s\\sentence-scanner-stack-reference.txt",directory);FILE *stacks=fopen(output_name,"wb");
 if(!stacks){fclose(out);sentence_special_failed=1;return;}
 unsigned total=0;
 for(unsigned reset=0;reset<2&&!sentence_special_failed;reset++){
  FILE *in=fopen(input_name,"rb");if(!in){sentence_special_failed=1;break;}
  unsigned count=0;if(fscanf(in,"%u\n",&count)!=1||!count||count>250000)sentence_special_failed=1;
  if(reset==0){total=count;if(!sentence_special_failed&&(fprintf(out,"cases=%u variants=2\n",count)<0||fprintf(stacks,"cases=%u variants=2\n",count)<0))sentence_special_failed=1;}
  else if(count!=total)sentence_special_failed=1;
  union {uintptr_t align;unsigned char bytes[0x30];} fake;memcpy(fake.bytes,self,sizeof(fake.bytes));*(void **)(fake.bytes+0x28)=NULL;
  typedef int(__cdecl *InitFn)(void *,void *);typedef void(__cdecl *ResetFn)(void *);
  if(!sentence_special_failed&&(((InitFn)((char *)module+0x148520))(fake.bytes,*(void **)((char *)self+8))!=0||!*(void **)(fake.bytes+0x28)))sentence_special_failed=1;
  for(unsigned index=0;index<count&&!sentence_special_failed;index++){
   char line[4200];wchar_t text[1025]={0};if(!fgets(line,sizeof(line),in)){sentence_special_failed=1;break;}
   size_t n=strcspn(line,"\r\n");if(line[n]!='\n'&&line[n]!='\r'){sentence_special_failed=1;break;}line[n]=0;
   unsigned length=0;if(strcmp(line,"-")){
    if(!n||n%4||n/4>1024){sentence_special_failed=1;break;}length=(unsigned)(n/4);
    for(unsigned at=0;at<length;at++){
     unsigned code=0;for(unsigned digit=0;digit<4;digit++){
      char c=line[at*4+digit];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){sentence_special_failed=1;break;}
      code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);
     }
     if(sentence_special_failed||!code){sentence_special_failed=1;break;}text[at]=(wchar_t)code;
    }
   }
   if(sentence_special_failed)break;
   if(reset)((ResetFn)((char *)module+0x148850))(fake.bytes);
   char *state=*(char **)(fake.bytes+0x28);unsigned before_failed=*(unsigned *)(state+0x100);int before_top=*(int *)(state+0x104);
   int status=original_sentence_break(fake.bytes,text,length);
   if(fprintf(stacks,"%u %u %u %d %u %d\n",reset,index,before_failed,before_top,*(unsigned *)(state+0x100),*(int *)(state+0x104))<0)sentence_special_failed=1;
   if(fprintf(out,"%u %u %d %u %u %u %u %u\n",reset,index,status,*(unsigned *)(fake.bytes+0x20),*(unsigned *)(fake.bytes+0x24),*(unsigned *)(state+0x2ec),*(unsigned *)(state+0x310),*(unsigned *)(state+0x314))<0)sentence_special_failed=1;
  }
  if(!sentence_special_failed&&fgetc(in)!=EOF)sentence_special_failed=1;
  if(ferror(in))sentence_special_failed=1;
  if(fclose(in))sentence_special_failed=1;
 }
 if(ferror(out)||ferror(stacks))sentence_special_failed=1;
 if(fclose(stacks))sentence_special_failed=1;
 if(fclose(out))sentence_special_failed=1;
}
