/* 在隔离进程内关联同一句的原词对象；文件只写稳定索引。 */
static void *punct_silence_words[1024],*punct_silence_origin_words[1024],*punct_silence_utterance;
static unsigned punct_silence_count,punct_silence_origin_count;static LONG punct_silence_origin_number,punct_silence_number,punct_silence_quote_number,punct_silence_end_number,punct_silence_boundary_number;
static void record_quote_origin_snapshot(LONG number,QuoteRangesTraceWord *words,unsigned count)
{
    punct_silence_origin_number=number;punct_silence_origin_count=count;
    for(unsigned i=0;i<count;i++)punct_silence_origin_words[i]=words[i].pointer;
}
static int record_punct_silence_snapshot(LONG number,void *utterance,PunctuationChainWord *words,unsigned count)
{
    if(!punct_silence_origin_number||count!=punct_silence_origin_count)return 0;
    for(unsigned i=0;i<count;i++)if(words[i].pointer!=punct_silence_origin_words[i])return 0;
    punct_silence_number=number;punct_silence_quote_number=0;punct_silence_end_number=0;punct_silence_boundary_number=0;punct_silence_utterance=utterance;punct_silence_count=count;
    for(unsigned i=0;i<count;i++)punct_silence_words[i]=words[i].pointer;
    return 1;
}
static int record_quote_punct_silence(LONG number,void *utterance,QuoteChainWord *words,unsigned count)
{
    if(!punct_silence_number || utterance!=punct_silence_utterance || count!=punct_silence_count)return 0;
    for(unsigned i=0;i<count;i++)if(words[i].pointer!=punct_silence_words[i])return 0;
    punct_silence_quote_number=number;return 1;
}
static int record_sentence_punct_silence(LONG number,void *utterance,SentenceEndWord *words,unsigned count)
{
    if(!punct_silence_number || !punct_silence_quote_number || utterance!=punct_silence_utterance || count!=punct_silence_count)return 0;
    for(unsigned i=0;i<count;i++)if(words[i].pointer!=punct_silence_words[i])return 0;
    punct_silence_end_number=number;punct_silence_boundary_number=0;return 1;
}
static int record_boundary_punct_silence(LONG number,void *utterance,BoundaryChainWord *words,unsigned count)
{
    if(!punct_silence_end_number || utterance!=punct_silence_utterance || count!=punct_silence_count)return 0;
    for(unsigned i=0;i<count;i++)if(words[i].pointer!=punct_silence_words[i])return 0;
    punct_silence_boundary_number=number;return 1;
}
static int associate_punct_silence(LONG number,void *utterance,SilenceFullWord *words,unsigned count)
{
    if(!punct_silence_number || !punct_silence_end_number || !punct_silence_boundary_number || utterance!=punct_silence_utterance || count!=punct_silence_count)return 0;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))return 0;
    snprintf(filename,sizeof(filename),"%s\\punct-silence-map-%ld.txt",directory,(long)number);FILE *file=fopen(filename,"wb");if(!file)return 0;
    int failed=fprintf(file,"origin=%ld punct=%ld quote=%ld end=%ld boundary=%ld count=%u\n",(long)punct_silence_origin_number,(long)punct_silence_number,(long)punct_silence_quote_number,(long)punct_silence_end_number,(long)punct_silence_boundary_number,count)<0;
    for(unsigned i=0;i<count;i++){
        int index=-1;for(unsigned j=0;j<count;j++)if(words[i].pointer==punct_silence_words[j])index=(int)j;
        if(index<0 || fprintf(file,"%d\n",index)<0)failed=1;
    }
    if(ferror(file))failed=1;
    if(fclose(file)!=0)failed=1;
    return !failed;
}
static int install_punctuation_silence_trace(void)
{
    return install_quote_ranges_trace() && install_punctuation_chain_trace() && install_quote_chain_trace() && install_sentence_end_trace() && install_boundary_chain_trace() && install_silence_full_trace();
}
