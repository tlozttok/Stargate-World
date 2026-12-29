package industrial;
import net.minecraft.client.Minecraft;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.*;
import net.minecraft.world.level.levelgen.WorldOptions;
import net.minecraft.world.level.levelgen.presets.WorldPresets;
import net.minecraftforge.event.TickEvent;
import java.nio.file.*;
import java.util.*;
import net.minecraft.client.resources.language.*;
import net.minecraft.locale.Language;
import net.minecraft.world.item.*;
import net.minecraftforge.registries.ForgeRegistries;
import static industrial.Industrial.obj;

final class Trial {
    boolean started;
    int waiting;
    static void capture(Industrial export,Minecraft mc)throws Exception {
        Language orig=Language.m_128107_();
        var install=I18n.class.getDeclaredMethod("m_118941_",Language.class);
        install.setAccessible(true);
        try{
            for(String code:List.of("zh_cn","en_us")){
                var lang=ClientLanguage.m_264420_(mc.m_91098_(),code.equals("zh_cn")?List.of("en_us","zh_cn"):List.of("en_us"),false);
                Language.m_128114_(lang);install.invoke(null,lang);
                var dict=new TreeMap<>(lang.getLanguageData());
                export.save("lang_"+code+".json",dict);
                export.rows("item_text_"+code,ForgeRegistries.ITEMS.getValues(),ForgeRegistries.ITEMS::getKey,i->{
                    var item=i.m_7968_();
                    if(item.m_41619_())item=new ItemStack(i);
                    var result=obj("name",item.m_41786_().getString(),"key",i.m_5524_());
                    try {
                        Industrial.tooltipKeys.set(0);
                        var lines=item.m_41651_(mc.f_91074_,TooltipFlag.f_256752_).stream().map(c->c.getString()).toList();
                        result.put("tooltip",lines);
                        var extra=item.m_41651_(mc.f_91074_,TooltipFlag.f_256730_).stream().map(c->c.getString()).toList();
                        if(!lines.equals(extra))result.put("advanced",extra);
                        String[] keys={"","shift","ctrl","shiftCtrl","alt"};
                        for(int mask=1;mask<=4;mask++){
                            Industrial.tooltipKeys.set(mask);
                            var expanded=item.m_41651_(mc.f_91074_,TooltipFlag.f_256752_).stream().map(c->c.getString()).toList();
                            if(!lines.equals(expanded)&&!result.containsValue(expanded))result.put(keys[mask],expanded);
                        }
                    }catch(Exception|AssertionError|LinkageError e){result.put("tooltipError",e.toString());}
                    finally {Industrial.tooltipKeys.remove();}
                    return result;
                });
                export.rows("fluid_text_"+code,ForgeRegistries.FLUIDS.getValues(),ForgeRegistries.FLUIDS::getKey,f->{
                    var t=((net.minecraftforge.common.extensions.IForgeFluid)f).getFluidType();
                    return obj("key",t.getDescriptionId(),"name",t.getDescription().getString());
                });
                export.rows("block_text_"+code,ForgeRegistries.BLOCKS.getValues(),ForgeRegistries.BLOCKS::getKey,b->
                    obj("key",b.m_7705_(),"name",b.m_49954_().getString()));
            }
        }finally{Language.m_128114_(orig);install.invoke(null,orig);}
        export.finish();
    }
    void tick(TickEvent.ClientTickEvent e) {
        if(e.phase!=TickEvent.Phase.END)return;
        Minecraft mc=Minecraft.m_91087_();
        if(Industrial.pending!=null && mc.f_91074_!=null && mc.f_91073_!=null){
            var export=Industrial.pending; Industrial.pending=null;
            try{capture(export,mc);}catch(Exception|LinkageError|AssertionError ex){ex.printStackTrace();Industrial.done=true;}
        }
        if(!Boolean.getBoolean("industrial.trial"))return;
        if(Industrial.done) {
            if(++waiting==100) mc.m_91395_();
            return;
        }
        if(started || mc.m_91265_()!=null || mc.f_91080_==null)return;
        started=true;
        if(Files.exists(Path.of("saves","IndustrialTest")))throw new IllegalStateException("Use a fresh trial");
        var settings=new LevelSettings("IndustrialTest", GameType.SURVIVAL,false,Difficulty.PEACEFUL,false,new GameRules(),WorldDataConfiguration.f_244649_);
        mc.m_231466_().m_233157_("IndustrialTest",settings,new WorldOptions(417,false,false),WorldPresets::m_246552_);
    }
}
