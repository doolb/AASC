package com.aasc.mnntest

/** 仅本测试包使用；MNN固定revision的池会缓存首次线程数，需在无会话时重建。 */
object NativePoolControl {
    init { System.loadLibrary("mnn_test_control") }
    external fun reset()
    external fun workerStatus(requested: Int, mask: Long, bind: Boolean): String
}
