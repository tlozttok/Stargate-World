package industrial;
import com.google.gson.*;
import com.gregtechceu.gtceu.api.registry.GTRegistries;
import com.gregtechceu.gtceu.api.machine.MultiblockMachineDefinition;
import com.gregtechceu.gtceu.api.pattern.*;
import com.gregtechceu.gtceu.api.pattern.predicates.SimplePredicate;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.event.lifecycle.FMLLoadCompleteEvent;
import net.minecraftforge.fml.javafmlmod.FMLJavaModLoadingContext;
import net.minecraftforge.registries.ForgeRegistries;
import java.util.*;
import java.nio.file.*;
import java.io.*;
import java.lang.reflect.Field;

final class Structures {
    static Object field(BlockPattern pattern,String key) throws Exception {
        Field f=BlockPattern.class.getDeclaredField(key);
        f.setAccessible(true);
        return f.get(pattern);
    }
    static class ExportData {
        String id;
        Object axes, repetitions, centerOffset;
        int[] size;
        int[][][] grid;
        List<Object> slots=new ArrayList<>(), rules=new ArrayList<>();
        List<String> warnings=new ArrayList<>();
        transient IdentityHashMap<SimplePredicate,Integer> ids=new IdentityHashMap<>();
        transient Map<Object,Integer> slotIds=new HashMap<>();
        int rule(SimplePredicate p) {
            if(ids.containsKey(p)) return ids.get(p);
            int n=rules.size();
            ids.put(p,n);
            var entry=new LinkedHashMap<String,Object>();
            rules.add(entry);
            entry.put("type",p==SimplePredicate.ANY?"ANY":p==SimplePredicate.AIR?"AIR":p.type);
            entry.put("global",new int[]{p.minCount,p.maxCount});
            entry.put("layer",new int[]{p.minLayerCount,p.maxLayerCount});
            entry.put("preview",p.previewCount);
            entry.put("io",p.io);
            entry.put("hideFormed",p.disableRenderFormed);
            var blocks=new LinkedHashSet<String>();
            entry.put("blocks",blocks);
            try {
                if(p.candidates!=null) for(var info:p.candidates.get()) {
                    var state=info.getBlockState();
                    var key=ForgeRegistries.BLOCKS.getKey(state.m_60734_());
                    if(key!=null) blocks.add(key.toString());
                }
                if(blocks.isEmpty() && p!=SimplePredicate.ANY && p!=SimplePredicate.AIR)
                    warnings.add("No candidates for rule "+n);
            } catch(Exception | LinkageError | AssertionError ex) { warnings.add("Rule "+n+": "+ex); }
            return n;
        }
        int slot(TraceabilityPredicate t) {
            var entry=Map.of("controller",t.isController,"common",t.common.stream().map(this::rule).toList(),
                             "limited",t.limited.stream().map(this::rule).toList());
            return slotIds.computeIfAbsent(entry,k->{slots.add(k);return slots.size()-1;});
        }
        void read(BlockPattern bp) throws Exception {
            axes=bp.structureDir;
            repetitions=bp.aisleRepetitions;
            centerOffset=field(bp,"centerOffset");
            var arr=(TraceabilityPredicate[][][])field(bp,"blockMatches");
            size=new int[]{arr[0][0].length,arr[0].length,arr.length};
            grid=new int[size[2]][size[1]][size[0]];
            IdentityHashMap<TraceabilityPredicate,Integer> memo=new IdentityHashMap<>();
            for(int z=0;z<size[2];z++) for(int y=0;y<size[1];y++) for(int x=0;x<size[0];x++)
                grid[z][y][x]=memo.computeIfAbsent(arr[z][y][x],this::slot);
        }
    }
}
