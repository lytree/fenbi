using Avalonia.Controls;
using Avalonia.Threading;
using QBank.Admin.ViewModels;

namespace QBank.Admin.Views;

public partial class LogsView : UserControl
{
    private LogsViewModel? _vm;

    public LogsView()
    {
        InitializeComponent();
        DataContextChanged += (_, _) => Attach();
        AttachedToVisualTree += (_, _) => Attach();
        DetachedFromVisualTree += (_, _) => Detach();
    }

    private void Attach()
    {
        if (ReferenceEquals(_vm, DataContext)) return;
        Detach();
        if (DataContext is LogsViewModel vm)
        {
            _vm = vm;
            vm.ScrollToEndRequested += ScrollToEnd;
        }
    }

    private void Detach()
    {
        if (_vm is not null) _vm.ScrollToEndRequested -= ScrollToEnd;
        _vm = null;
    }

    /// <summary>
    /// 滚到最新一行。排到 Background 优先级：新行刚加进集合时布局还没算好，
    /// 立刻 ScrollIntoView 会滚到倒数第二行附近，看着像"少一行"。
    /// </summary>
    private void ScrollToEnd()
    {
        var vm = _vm;
        if (vm is null || vm.Rows.Count == 0) return;
        Dispatcher.UIThread.Post(() =>
        {
            if (vm.Rows.Count == 0) return;
            LogList.ScrollIntoView(vm.Rows[^1]);
        }, DispatcherPriority.Background);
    }
}
