package industrial.probe;
import com.gregtechceu.gtceu.utils.GTUtil;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import industrial.Industrial;

/** Scoped to the exporting thread during a tooltip call. Never sends key events. */
@Mixin(value=GTUtil.class,remap=false)
abstract class GTTooltipKeys {
    @Inject(method="isShiftDown()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeShift(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(1,cb);}
    @Inject(method="isCtrlDown()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeCtrl(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(2,cb);}
    @Inject(method="isAltDown()Z",at=@At("HEAD"),cancellable=true,remap=false)
    private static void probeAlt(CallbackInfoReturnable<Boolean> cb){Industrial.probeKey(4,cb);}
}

