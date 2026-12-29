package industrial.probe;
import net.minecraft.client.gui.screens.Screen;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import industrial.Industrial;

/** Scoped to the exporting thread during a tooltip call. Never sends key events. */
@Mixin(value=Screen.class,remap=false)
abstract class TooltipKeys {
    @Inject(method="m_96638_()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeShift(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(1,cb);}
    @Inject(method="m_96637_()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeCtrl(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(2,cb);}
    @Inject(method="m_96639_()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeAlt(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(4,cb);}
}
