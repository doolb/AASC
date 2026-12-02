package com.aasc.display

import org.json.JSONObject

/** 共享状态由实际加载的原生库返回，不能仅凭 APK 构建配置宣称共享已经生效。 */
object AsrSharedWeights {
    fun snapshot(): JSONObject {
        return try {
            JSONObject(nativeSnapshot())
        } catch (_: UnsatisfiedLinkError) {
            JSONObject().put("available", false)
        } catch (_: Exception) {
            JSONObject().put("available", false)
        }
    }

    private external fun nativeSnapshot(): String
}
