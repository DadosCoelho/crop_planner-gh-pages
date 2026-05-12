import os
import sys
import webview


def get_base_path():
    """Retorna o diretório base, compatível com PyInstaller."""
    if getattr(sys, 'frozen', False):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def main():
    base_path = get_base_path()
    html_file = os.path.join(base_path, 'index.html')
    url = 'file:///' + html_file.replace('\\', '/')

    webview.create_window(
        'Stardew Valley Crop Planner',
        url=url,
        width=1400,
        height=900,
        resizable=True,
        fullscreen=False,
        maximized=True,
        text_select=True,
    )

    webview.start(debug=False)


if __name__ == '__main__':
    main()
