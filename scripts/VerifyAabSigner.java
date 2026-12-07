// Offline JDK signature verification. No trust store or production private key.
// The independently reviewed leaf certificate SHA-256 is the trust pin.
import java.io.InputStream;
import java.security.CodeSigner;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Set;
import java.util.jar.JarFile;
import java.util.jar.JarEntry;

class VerifyAabSigner {
    private static boolean signatureMetadata(String name) {
        String upper = name.toUpperCase(Locale.ROOT);
        return upper.equals("META-INF/MANIFEST.MF")
            || upper.matches("META-INF/[A-Z0-9_-]{1,8}\\.(SF|RSA|DSA|EC)");
    }

    static void verify(String path, String expected) throws Exception {
        if (!expected.matches("[a-f0-9]{64}")) throw new SecurityException();
        Set<String> seen = new HashSet<>();
        long total = 0;
        int count = 0, payload = 0;
        byte[] buffer = new byte[65536];
        try (JarFile jar = new JarFile(path, true)) {
            var entries = jar.entries();
            while (entries.hasMoreElements()) {
                JarEntry entry = entries.nextElement();
                String name = entry.getName();
                if (++count > 100000 || !seen.add(name)) throw new SecurityException();
                if (entry.isDirectory()) continue;
                if (entry.getSize() < 0 || entry.getSize() > 4L*1024*1024*1024) throw new SecurityException();
                try (InputStream stream = jar.getInputStream(entry)) {
                    int n;
                    while ((n = stream.read(buffer)) != -1) {
                        total += n;
                        if (total > 4L*1024*1024*1024) throw new SecurityException();
                    }
                }
                if (signatureMetadata(name)) continue;
                CodeSigner[] signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1) throw new SecurityException();
                Certificate leaf = signers[0].getSignerCertPath().getCertificates().get(0);
                String actual = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(leaf.getEncoded()));
                if (!actual.equals(expected)) throw new SecurityException();
                payload++;
            }
        }
        if (payload == 0) throw new SecurityException();
    }

    public static void main(String[] args) {
        try {
            if (args.length != 2) throw new IllegalArgumentException();
            verify(args[0], args[1]);
            System.out.println("AAB_PINNED_SIGNER_VERIFIED");
        } catch (Exception error) {
            System.err.println("AAB signature or pinned signer verification failed");
            System.exit(1);
        }
    }
}
