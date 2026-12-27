import io.github.skylens.mobile.core.*;
import java.io.File;
import java.io.FileInputStream;
import java.nio.file.Files;
import java.util.List;
import org.json.JSONObject;

/** Pass a full ZIP, its corresponding lightweight ZIP, and optionally an older snapshot ZIP. */
public final class SnapshotPairTest {
    private static void check(boolean ok, String error) {
        if (!ok) throw new AssertionError(error);
    }

    private static MapEntry load(String path, Library lib, boolean lite) throws Exception {
        File file = new File(path);
        try (FileInputStream stream = new FileInputStream(file)) {
            List<MapEntry> entries = Importer.importZip(stream, file.length(), file.getName(), lib, Progress.NONE);
            check(entries.size() == 1 && entries.get(0).lite == lite, "Wrong archive type " + file);
            MapEntry entry = entries.get(0);
            System.out.println(entry.id + " lite=" + entry.lite + " buildings=" + entry.buildings + " roads=" + entry.roads);
            return entry;
        }
    }

    public static void main(String[] args) throws Exception {
        Library lib = new Library(Files.createTempDirectory("atlas-pair-").toFile());
        lib.init();
        MapEntry full = load(args[0], lib, false);
        MapEntry lite = load(args[1], lib, true);
        File manifest = new File(lib.dataDir(lite.id), "manifest.json");
        JSONObject meta = new JSONObject(new String(Files.readAllBytes(manifest.toPath()), "UTF-8"));
        check(full.id.equals(meta.getString("sourceDatasetId")), "Different source snapshots");
        check(lib.list().size() == 2 && full.buildings == lite.buildings && full.roads == lite.roads, "Pair mismatch");
        lib.rename(lite.id, "test lite");
        check(lib.get(lite.id).lite && full.name.equals(lib.get(full.id).name), "Lost metadata on rename");
        MapRouter router = new MapRouter(path -> null, lib.dataDir(full.id), lib);
        try (java.io.InputStream list = router.resolve("/atlas-history.json").stream) {
            check(new org.json.JSONArray(new String(list.readAllBytes(), "UTF-8")).length()==2, "History list");
        }
        String base = "/atlas-history/"+lite.id+"/";
        MapRouter.Resource stats = router.resolve(base+"GeoJSON/Area_Boundary.json");
        check(stats.status == 200, "Missing district summary");
        stats.stream.close();
        check(router.resolve(base+"GeoJSON/Building_Boundary.json").status==404, "Unexpected history access");
        lib.remove(lite.id);
        check(router.resolve(base+"manifest.json").status==404, "Deleted snapshot still available");
        check(lib.get(lite.id) == null && lib.get(full.id) != null, "Delete affected full snapshot");
        if (args.length > 2) load(args[2], lib, false);
        for (MapEntry entry : lib.list()) lib.remove(entry.id);
        System.out.println("Snapshot pair OK");
    }
}
