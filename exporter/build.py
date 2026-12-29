from pathlib import Path
import subprocess,zipfile
root=Path(__file__).resolve().parent
mc=root.parents[1]/'.minecraft'
mods=mc/'versions/GregTech Leisure-2/mods'
libs=mc/'libraries'
cp=[next(libs.rglob(x+'.jar')) for x in ['*-47.4.16-client','*-47.4.16-universal','javafmllanguage-*47.4.16','fmlcore-*47.4.16','fmlloader-*47.4.16','eventbus-6.2.33','gson-2.10','guava-31.1-jre','forgespi-7.0.1','client-1.20.1-*-srg','datafixerupper-6.0.8']]
cp += [next(mods.glob(x+'*.jar')) for x in ['gtceu-','ldlib-','ftb-library-']]
out=root/'build'
cp.append(next(libs.rglob('mixin-0.8.5.jar')))
cp += [next(libs.rglob(x+'.jar')) for x in ['mergetool-1.1.5-api','brigadier-1.1.8','fastutil-8.5.9','joml-1.10.5','maven-artifact-3.8.5']]
out.mkdir(exist_ok=True)
for f in out.glob('industrial/**/*.class'): f.unlink()
subprocess.run(['javac','--release','17','-proc:none','-encoding','UTF-8','-cp',';'.join(map(str,cp)),'-d',out,*sorted((root/'forge').glob('*.java'))],check=True)
with zipfile.ZipFile(out/'gtlindustrial-1.1.0.jar','w',8) as z:
    z.write(root/'forge/META-INF/mods.toml','META-INF/mods.toml')
    z.writestr('META-INF/MANIFEST.MF','Manifest-Version: 1.0\r\nMixinConfigs: gtlindustrial.mixins.json\r\n\r\n')
    z.writestr('gtlindustrial.mixins.json','{"required":true,"minVersion":"0.8","package":"industrial.probe","compatibilityLevel":"JAVA_17","client":["TooltipKeys","GTTooltipKeys"],"injectors":{"defaultRequire":1}}')
    for f in out.glob('industrial/**/*.class'): z.write(f,f.relative_to(out))



