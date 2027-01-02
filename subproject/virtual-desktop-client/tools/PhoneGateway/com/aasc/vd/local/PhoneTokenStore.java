package com.aasc.vd.local;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** 仅由本应用的共享设置页调用。固定文件、固定密钥名，无导出组件或远程访问入口。 */
public final class PhoneTokenStore {
    private PhoneTokenStore() {}
    private static final String NAME = "vd.mobile.token.v1";
    private static final String STORE = "AndroidKeyStore";
    private static final String AES = "AES/GCM/NoPadding";

    private static AtomicFile file(Context app) {
        return new AtomicFile(new File(app.getNoBackupFilesDir(), NAME));
    }

    private static SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        SecretKey value = (SecretKey)store.getKey(NAME, null);
        if (value != null || !create) return value;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        generator.init(new KeyGenParameterSpec.Builder(NAME,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return generator.generateKey();
    }

    // 空数组代表尚未设置，null 表示读取或验证失败，任何失败都不能当作免认证。
    public static synchronized byte[] load(Context app) {
        try {
            byte[] data = file(app).readFully();
            if (data.length != 12 + 32 + 16) return null;
            Cipher cipher = Cipher.getInstance(AES);
            cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, data, 0, 12));
            return cipher.doFinal(data, 12, data.length - 12);
        } catch (FileNotFoundException missing) {
            return new byte[0];
        } catch (Exception error) {
            return null;
        }
    }

    // 只接收 SHA-256 摘要。空数组只用于机主显式清除，不能作为新的登录值。
    public static synchronized boolean save(Context app, byte[] digest) {
        AtomicFile target = file(app);
        FileOutputStream pending = null;
        try {
            if (digest.length == 0) {
                target.delete();
                KeyStore store = KeyStore.getInstance(STORE);
                store.load(null);
                if (store.containsAlias(NAME)) store.deleteEntry(NAME);
                return !target.getBaseFile().exists();
            }
            if (digest.length != 32) return false;
            Cipher cipher = Cipher.getInstance(AES);
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(digest);
            if (iv.length != 12 || encrypted.length != 48) return false;
            pending = target.startWrite();
            pending.write(iv);
            pending.write(encrypted);
            target.finishWrite(pending);
            pending = null;
            byte[] saved = load(app);
            if (saved == null) return false;
            try {
                return java.security.MessageDigest.isEqual(digest, saved);
            } finally {
                Arrays.fill(saved, (byte)0);
            }
        } catch (Exception error) {
            if (pending != null) target.failWrite(pending);
            return false;
        } finally {
            Arrays.fill(digest, (byte)0);
        }
    }
}
