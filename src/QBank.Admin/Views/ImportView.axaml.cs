using Avalonia.Controls;
using Avalonia.Markup.Xaml;

namespace QBank.Admin.Views;

public partial class ImportView : UserControl
{
    public ImportView() => InitializeComponent();

    private void InitializeComponent() => AvaloniaXamlLoader.Load(this);
}
