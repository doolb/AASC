package com.aasc.vd.local;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

// 设备秘密只放在应用私有不可备份目录。每个设备绑定独立系统密钥和认证附加数据。
public final class DesktopSecrets {
    private DesktopSecrets() {}
    public static synchronized byte[] access(Context app, String id, int action, byte[] input) {
        if (id == null || !id.matches("[0-9A-F]{64}") || input == null) return null;
        String alias = "vd.desktop.v1." + id;
        AtomicFile file = new AtomicFile(new File(app.getNoBackupFilesDir(), alias));
        FileOutputStream pending = null;
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (action == 2) {
                file.delete();
                if (store.containsAlias(alias)) store.deleteEntry(alias);
                return file.getBaseFile().exists() ? null : new byte[0];
            }
            SecretKey key = (SecretKey)store.getKey(alias, null);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] name = alias.getBytes(StandardCharsets.US_ASCII);
            if (action == 0) {
                if (key == null || !file.getBaseFile().exists()) return new byte[0];
                if (file.getBaseFile().length() > 2076) return null;
                byte[] data = file.readFully();
                if (data.length < 29 || data.length > 2076) return null;
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, data, 0, 12));
                cipher.updateAAD(name);
                return cipher.doFinal(data, 12, data.length - 12);
            }
            if (action != 1 || input.length == 0 || input.length > 2048) return null;
            if (key == null) {
                KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(alias,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256).build());
                key = generator.generateKey();
            }
            cipher.init(Cipher.ENCRYPT_MODE, key);
            cipher.updateAAD(name);
            byte[] bytes = cipher.doFinal(input);
            if (cipher.getIV().length != 12 || bytes.length != input.length + 16) return null;
            pending = file.startWrite();
            pending.write(cipher.getIV());
            pending.write(bytes);
            file.finishWrite(pending);
            pending = null;
            return new byte[0];
        } catch (Exception error) {
            if (pending != null) file.failWrite(pending);
            return null;
        } finally { Arrays.fill(input, (byte)0); }
    }
}
