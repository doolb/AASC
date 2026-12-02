// CPU调度与GPU循环共同使用；短任务提交使Windows可调度其他图形工作，避免TDR。
#define DECODE_MB_CHUNK 8
#define DECODE_FILTER_CHUNK 128
