package xaif;

/**
 * Копия `xaif.i` из APK (jadx: classes8.dex) — JNI-мост к libscplugin.so.
 * Единственное изменение: добавлен аксессор {@link #key()} для static key64.
 */
public class i {
    private static final byte[] i = {-71, -122, 104, -60, 67, 1, -72, -26, -103, -94, -3, -72, 119, -50, 47, -37, 77, -32, -14, 28, -45, -10, -36, -26, 120, 44, 36, -82, -24, -9, -7, 61, -36, -43, 125, 73, 84, -98, -52, 102, -104, 55, 4, 38, -109, 14, 117, -37, -11, 78, -117, 28, -31, 118, 16, -46, -74, 10, -109, -55, -59, -83, -88, 37};

    /** Добавлено для att-oracle: доступ к static key64 (в оригинале private). */
    public static byte[] key() {
        return i;
    }

    public static native byte[] a(String str, String str2);

    public static native byte[] b(byte[] bArr, String str);

    public static native String c(String str, String str2);

    public static native byte[] d(String str, String str2, int i2);

    public static native String e(String str, String str2);

    public static native byte[] f(byte[] bArr);

    public static native String g(String str, String str2);

    public static native byte[] h(String str, String str2);
}
