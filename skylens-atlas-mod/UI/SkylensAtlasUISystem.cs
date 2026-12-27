using Game;
using Game.SceneFlow;
using Game.UI;
using UnityEngine.Scripting;

namespace SkylensAtlas.UI
{
    public sealed partial class SkylensAtlasUISystem : UISystemBase
    {
        public override GameMode gameMode => GameMode.All;

        [Preserve]
        protected override void OnCreate()
        {
            base.OnCreate();
            Mod.Log.Info("SKYLENS Atlas lifecycle system created.");
        }

        [Preserve]
        protected override void OnUpdate()
        {
            base.OnUpdate();
            var mod = Mod.Current;
            if (mod == null) return;
            var manager = GameManager.instance;
            mod.TickMainMenu(manager != null && manager.gameMode == GameMode.MainMenu && !manager.isGameLoading);
            mod.Tick(manager != null && manager.gameMode == GameMode.Game && !manager.isGameLoading, World);
        }

        [Preserve]
        public SkylensAtlasUISystem() { }
    }
}
