package industrial;
import com.google.gson.*;
import com.gregtechceu.gtceu.api.*;
import com.gregtechceu.gtceu.api.data.chemical.ChemicalHelper;
import com.gregtechceu.gtceu.api.data.chemical.material.Material;
import com.gregtechceu.gtceu.api.data.chemical.material.properties.PropertyKey;
import net.minecraftforge.common.extensions.IForgeFluid;
import net.minecraftforge.common.ForgeHooks;
import com.gregtechceu.gtceu.api.machine.MultiblockMachineDefinition;
import com.gregtechceu.gtceu.api.recipe.*;
import com.gregtechceu.gtceu.api.registry.GTRegistries;
import com.gregtechceu.gtceu.api.data.worldgen.GTOreDefinition;
import com.gregtechceu.gtceu.api.data.worldgen.bedrockfluid.BedrockFluidDefinition;
import com.gregtechceu.gtceu.api.data.worldgen.bedrockore.BedrockOreDefinition;
import com.mojang.serialization.*;
import net.minecraft.resources.RegistryOps;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.*;
import net.minecraftforge.common.MinecraftForge;
import net.minecraftforge.event.server.ServerStartedEvent;
import net.minecraftforge.fml.ModList;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.registries.*;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.function.*;

@Mod("gtlindustrial")
public final class Industrial {
    static volatile boolean done;
    static volatile Industrial pending;
    static final ThreadLocal<Integer> tooltipKeys=new ThreadLocal<>();
    public static void probeKey(int bit,org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable<Boolean> cb){
        Integer mask=tooltipKeys.get();
        if(mask!=null)cb.setReturnValue((mask&bit)!=0);
    }
    static final Gson JSON=new GsonBuilder().disableHtmlEscaping().create();
    static final Path ROOT=Path.of("gtl-industrial");
    Path dir;
    MinecraftServer server;
    DynamicOps<JsonElement> ops;
    final Map<String,Integer> counts=new TreeMap<>();
    final List<Object> errors=new ArrayList<>();
    public Industrial(){
        MinecraftForge.EVENT_BUS.addListener(this::start);
        if(net.minecraftforge.fml.loading.FMLEnvironment.dist.isClient())
            MinecraftForge.EVENT_BUS.addListener(new Trial()::tick);
    }
    void start(ServerStartedEvent event){
        if(!Boolean.getBoolean("industrial.trial") && !Files.isRegularFile(ROOT.resolve("export.flag")))return;
        try{
            done=false;
            Files.createDirectories(ROOT);
            dir=Files.createTempDirectory(ROOT,"snapshot-");
            server=event.getServer();
            ops=RegistryOps.m_255058_(JsonOps.INSTANCE,server.m_206579_());
            counts.clear(); errors.clear();
            dump();
            if(net.minecraftforge.fml.loading.FMLEnvironment.dist.isClient())pending=this;else finish();
        }catch(Exception|LinkageError|AssertionError ex){ex.printStackTrace();done=true;}
        finally{server=null;ops=null;}
    }
    static Map<String,Object> obj(Object... args){
        var m=new LinkedHashMap<String,Object>();
        for(int i=0;i<args.length;i+=2)m.put(args[i].toString(),args[i+1]);
        return m;
    }
    void save(String file,Object value)throws IOException{
        try(var w=Files.newBufferedWriter(dir.resolve(file))){JSON.toJson(value,w);}
    }
    <T> void rows(String name,Collection<T> values,Function<T,?> key,Function<T,?> read)throws IOException{
        var list=new ArrayList<>(values);
        list.sort(Comparator.comparing(t->String.valueOf(key.apply(t))));
        try(var w=Files.newBufferedWriter(dir.resolve(name+".jsonl"))){
            for(var t:list){
                String id=String.valueOf(key.apply(t));
                String line;
                try{line=JSON.toJson(obj("id",id,"data",read.apply(t)));}
                catch(Exception|LinkageError|AssertionError e){
                    var err=obj("table",name,"id",id,"error",e.toString());
                    errors.add(err);line=JSON.toJson(err);
                }
                w.write(line);w.newLine();
            }
        }
        counts.put(name,list.size());
        System.out.println("[Industrial] "+name+" "+list.size()+" cumulativeErrors="+errors.size());
    }
    <T> Object encode(Codec<T> codec,T value){
        return codec.encodeStart(ops,value).getOrThrow(false,s->{});
    }
    <T> void registry(String name,IForgeRegistry<T> reg,Function<T,?> read)throws IOException{
        rows(name,reg.getValues(),reg::getKey,read);
        var tags=reg.tags();
        rows(name+"_tags",tags.stream().toList(),t->t.getKey().f_203868_(),
            t->t.stream().map(v->reg.getKey(v).toString()).sorted().toList());
    }
    void dump()throws Exception{
        registry("items",ForgeRegistries.ITEMS,i->{
            var p=ChemicalHelper.getPrefix(i);
            var entry=ChemicalHelper.getUnificationEntry(i);
            var mat=entry==null?null:entry.material;
            var info=ChemicalHelper.getMaterialInfo(i);
            return obj("key",i.m_5524_(),"stack",i.m_41459_(),"damage",i.m_41462_(),"class",i.getClass().getName(),
                "burnTicks",ForgeHooks.getBurnTime(new ItemStack(i),RecipeType.f_44108_),
                "remainder",i.m_41469_()==null?null:String.valueOf(ForgeRegistries.ITEMS.getKey(i.m_41469_())),
                "prefix",p==null?null:p.name,"material",mid(mat),"units",mat==null||p==null?null:p.getMaterialAmount(mat),
                "recycling",info==null?null:info.getMaterials().stream().map(s->obj("material",mid(s.material()),"units",s.amount())).toList());
        });
        registry("blocks",ForgeRegistries.BLOCKS,b->obj("key",b.m_7705_(),"item",String.valueOf(ForgeRegistries.ITEMS.getKey(b.m_5456_()))));
        registry("fluids",ForgeRegistries.FLUIDS,f->{
            var t=((IForgeFluid)f).getFluidType();
            return obj("source",f.m_7444_(f.m_76145_()),"class",f.getClass().getName(),
                "material",mid(ChemicalHelper.getMaterial(f)),"bucket",String.valueOf(ForgeRegistries.ITEMS.getKey(f.m_6859_())),
                "key",t.getDescriptionId(),"temperature",t.getTemperature(),"density",t.getDensity(),"viscosity",t.getViscosity());
        });
        rows("materials",GTCEuAPI.materialManager.getRegisteredMaterials(),Industrial::mid,this::material);
        var machines=GTRegistries.MACHINES.values();
        rows("machines",machines,m->m.getId(),m->obj("tier",m.getTier(),"multiblock",m instanceof MultiblockMachineDefinition,
            "block",String.valueOf(ForgeRegistries.BLOCKS.getKey(m.getBlock())),
            "types",m.getRecipeTypes()==null?List.of():Arrays.stream(m.getRecipeTypes()).filter(Objects::nonNull).map(t->t.registryName.toString()).toList()));
        rows("structures",machines.stream().filter(m->m instanceof MultiblockMachineDefinition).toList(),m->m.getId(),m->{
            var doc=new Structures.ExportData();
            doc.id=m.getId().toString();
            try{doc.read(((MultiblockMachineDefinition)m).getPatternFactory().get());}
            catch(Exception e){throw new IllegalStateException(e);}
            return doc;
        });
        rows("recipe_types",GTRegistries.RECIPE_TYPES.values(),t->t.registryName,t->
            obj("fuel",t.isFuelRecipeType(),"research",t.isHasResearchSlot(),"group",t.group,
            "maxInputs",caps(t.maxInputs),"maxOutputs",caps(t.maxOutputs),
            "customRunners",t.getCustomRecipeLogicRunners().size(),"proxyCount",t.getProxyRecipes().values().stream().mapToInt(List::size).sum()));
        var veins=GTRegistries.ORE_VEINS;
        rows("ore_veins",veins.values(),veins::getKey,v->encode(GTOreDefinition.FULL_CODEC,v));
        var fluids=GTRegistries.BEDROCK_FLUID_DEFINITIONS;
        rows("bedrock_fluids",fluids.values(),fluids::getKey,v->encode(BedrockFluidDefinition.FULL_CODEC,v));
        var ores=GTRegistries.BEDROCK_ORE_DEFINITIONS;
        rows("bedrock_ores",ores.values(),ores::getKey,v->encode(BedrockOreDefinition.FULL_CODEC,v));
        var recipes=server.m_129894_().m_44051_();
        rows("recipes",recipes,r->r.m_6423_(),this::recipe);
        var proxies=new ArrayList<GTRecipe>();
        for(var t:GTRegistries.RECIPE_TYPES.values())for(var list:t.getProxyRecipes().values())proxies.addAll(list);
        rows("proxy_recipes",proxies,r->r.m_6423_(),this::recipe);
        var resources=server.m_177941_().m_214159_("recipes",r->r.m_135815_().endsWith(".json"));
        rows("recipe_sources",resources.keySet(),r->r.m_135827_()+":"+r.m_135815_().substring(8,r.m_135815_().length()-5),r->{
            var res=resources.get(r);
            try(var reader=res.m_215508_()){return obj("pack",res.m_215506_(),"json",JsonParser.parseReader(reader));}
            catch(IOException e){throw new UncheckedIOException(e);}
        });
        for(String f:List.of("gtceu.yaml","gtlcore.yaml","gtladditions.yaml")){
            var path=Path.of("config",f);
            if(Files.isRegularFile(path))Files.copy(path,dir.resolve(f));
        }
        Path book=Path.of("config/ftbquests/quests");
        if(Files.isDirectory(book))try(var paths=Files.walk(book)){
            rows("quest_files",paths.filter(p->p.toString().endsWith(".snbt")&&!p.startsWith(book.resolve("lang"))).toList(),
                p->book.relativize(p).toString().replace('\\','/'),p->{
                    try {
                        var tag=dev.ftb.mods.ftblibrary.snbt.SNBT.tryRead(p);
                        return net.minecraft.nbt.NbtOps.f_128958_.convertTo(JsonOps.INSTANCE,Objects.requireNonNull(tag));
                    } catch(IOException e){throw new UncheckedIOException(e);}
                });
        }
        var mods=new TreeMap<String,String>();
        ModList.get().getMods().forEach(m->mods.put(m.getModId(),m.getVersion().toString()));
        save("manifest.tmp",obj("schema",1,"counts",counts,"mods",mods,"errors",errors.size(),
            "materialUnit",GTValues.M,"voltages",GTValues.V,"recipeVoltages",GTValues.VA,"tiers",GTValues.VN,
            "dimensions",server.m_129784_().stream().map(k->k.m_135782_().toString()).sorted().toList()));
    }
    void finish() throws IOException {
        var manifest=JsonParser.parseString(Files.readString(dir.resolve("manifest.tmp"))).getAsJsonObject();
        manifest.add("counts",JSON.toJsonTree(counts));
        manifest.addProperty("errors",errors.size());
        save("errors.json",errors);
        save("manifest.tmp",manifest);
        Files.move(dir.resolve("manifest.tmp"),dir.resolve("manifest.json"));
        Files.deleteIfExists(ROOT.resolve("export.flag"));
        System.out.println("[Industrial] completed "+dir+" "+counts+" errors="+errors.size());
        done=true;
    }
    static String mid(Material m){return m==null?null:m.getResourceLocation().toString();}
    Object material(Material m){
        var d=obj("formula",m.getChemicalFormula(),"color",m.getMaterialRGB(),"blastTemperature",m.getBlastTemperature(),
            "components",m.getMaterialComponents().stream().map(c->obj("material",mid(c.material()),"amount",c.amount())).toList());
        var w=m.getProperty(PropertyKey.WIRE);
        if(w!=null)d.put("wire",obj("voltage",w.getVoltage(),"amps",w.getAmperage(),"loss",w.getLossPerBlock(),
            "superconductor",w.isSuperconductor(),"criticalTemperature",w.getSuperconductorCriticalTemperature()));
        var f=m.getProperty(PropertyKey.FLUID_PIPE);
        if(f!=null)d.put("fluidPipe",obj("throughput",f.getThroughput(),"channels",f.getChannels(),"maxTemperature",f.getMaxFluidTemperature(),
            "acidProof",f.isAcidProof(),"gasProof",f.isGasProof(),"plasmaProof",f.isPlasmaProof(),"cryoProof",f.isCryoProof()));
        var p=m.getProperty(PropertyKey.ITEM_PIPE);
        if(p!=null)d.put("itemPipe",obj("priority",p.getPriority(),"rate",p.getTransferRate()));
        var o=m.getProperty(PropertyKey.ORE);
        if(o!=null)d.put("ore",obj("multiplier",o.getOreMultiplier(),"byproductMultiplier",o.getByProductMultiplier(),
            "smelt",mid(o.getDirectSmeltResult()),"byproducts",o.getOreByProducts().stream().map(Industrial::mid).toList(),
            "separated",o.getSeparatedInto().stream().map(Industrial::mid).toList()));
        return d;
    }
    Object caps(Map<com.gregtechceu.gtceu.api.capability.recipe.RecipeCapability<?>,Integer> map){
        var out=new TreeMap<String,Integer>();map.forEach((k,v)->out.put(k.name,v));return out;
    }
    Object io(Map<com.gregtechceu.gtceu.api.capability.recipe.RecipeCapability<?>,List<com.gregtechceu.gtceu.api.recipe.content.Content>> map){
        var out=new TreeMap<String,Object>();
        map.forEach((cap,list)->out.put(cap.name,list.stream().map(c->
            obj("value",cap.serializer.toJsonContent(c).getAsJsonObject().get("content"),"chance",c.chance,"maxChance",c.maxChance,"tierChanceBoost",c.tierChanceBoost,
            "slot",c.slotName,"ui",c.uiName)).toList()));
        return out;
    }
    Object logic(Map<com.gregtechceu.gtceu.api.capability.recipe.RecipeCapability<?>,com.gregtechceu.gtceu.api.recipe.chance.logic.ChanceLogic> map){
        var out=new TreeMap<String,String>();map.forEach((k,v)->out.put(k.name,GTRegistries.CHANCE_LOGICS.getKey(v)));return out;
    }
    Object stack(ItemStack s){
        return obj("item",String.valueOf(ForgeRegistries.ITEMS.getKey(s.m_41720_())),"count",s.m_41613_(),"nbt",s.m_41783_()==null?null:s.m_41783_().toString());
    }
    // In 1.20.1 the generic ingredient list is empty for smithing.
    static List<JsonElement> smithing(Recipe<?> r){
        try{
            Object base=r;
            if(!(r instanceof SmithingTransformRecipe || r instanceof SmithingTrimRecipe))
                base=r.getClass().getMethod("getCompose").invoke(r);
            boolean trim=base instanceof SmithingTrimRecipe;
            Class<?> cls=trim?SmithingTrimRecipe.class:SmithingTransformRecipe.class;
            var keys=trim?List.of("f_265958_","f_266040_","f_266053_"):List.of("f_265949_","f_265888_","f_265907_");
            var slots=new ArrayList<JsonElement>();
            for(String key:keys){
                var field=cls.getDeclaredField(key);
                field.setAccessible(true);
                slots.add(((Ingredient)field.get(base)).m_43942_());
            }
            return slots;
        }catch(ReflectiveOperationException e){throw new IllegalStateException(e);}
    }
    Object recipe(Recipe<?> r){
        var data=obj("class",r.getClass().getName(),"serializer",String.valueOf(ForgeRegistries.RECIPE_SERIALIZERS.getKey(r.m_7707_())));
        if(r instanceof GTRecipe g){
            data.putAll(obj("kind","gt","type",g.recipeType.registryName.toString(),"duration",g.duration,"fuel",g.isFuel,
                "inputs",io(g.inputs),"outputs",io(g.outputs),"tickInputs",io(g.tickInputs),"tickOutputs",io(g.tickOutputs),
                "chanceLogic",obj("inputs",logic(g.inputChanceLogics),"outputs",logic(g.outputChanceLogics),
                "tickInputs",logic(g.tickInputChanceLogics),"tickOutputs",logic(g.tickOutputChanceLogics)),
                "conditions",g.conditions.stream().map(c->obj("type",GTRegistries.RECIPE_CONDITIONS.getKey(c.getType()),
                "reverse",c.isReverse(),"data",c.serialize())).toList(),"nbt",String.valueOf(g.data),
                "parallels",g.parallels,"ocTier",g.ocTier,"actions",g.ingredientActions==null?0:g.ingredientActions.size()));
        }else{
            data.putAll(obj("kind","other","type",String.valueOf(ForgeRegistries.RECIPE_TYPES.getKey(r.m_6671_())),
                "special",r.m_5598_(),"result",stack(r.m_8043_(server.m_206579_())),
                "ingredients",r.m_7527_().stream().map(i->i.m_43942_()).toList()));
            if(r instanceof SmithingRecipe){
                data.put("ingredients",smithing(r));
                data.put("roles",List.of("template","base","addition"));
                if(r instanceof SmithingTrimRecipe)data.put("special",true);
            }
            if(r instanceof ShapedRecipe s)data.putAll(obj("width",s.m_44220_(),"height",s.m_44221_()));
            if(r instanceof AbstractCookingRecipe c)data.putAll(obj("duration",c.m_43753_(),"experience",c.m_43750_()));
        }
        return data;
    }
}

