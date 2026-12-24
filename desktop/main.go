package main

import (
	_ "embed"
	"log"
	"runtime"
	"sync/atomic"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"
)

//go:embed resources/tray.png
var trayIcon []byte

var activeLauncher atomic.Pointer[launcher]

func main() {
	mygo.App.OnSecondInstance(func(args []string, workingDir string) {
		if l := activeLauncher.Load(); l != nil {
			l.openWorkbench()
		}
	})
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	mygo.Use(updater.New(updater.Options{
		Language:               "zh-Hans",
		DisableAutomaticChecks: true,
	}))

	mygo.App.OnWindowAllClosed(func() {})
	if runtime.GOOS == "darwin" {
		mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
	}
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) { stopActiveLauncher() })
	mygo.App.OnQuit(func() { stopActiveLauncher() })

	mygo.App.WhenReady(func() {
		runWhenReady(startTrayAndServer, mygo.Updater.ConfirmStart)
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatalf("better-herdr: %v", err)
	}
}

// runWhenReady 在应用就绪后启动托盘与服务端，并确认本次启动成功。
// 菜单栏/托盘应用没有窗口，mygo 不会通过首个窗口显示或正常退出自动确认
// 更新后的首次启动；不调用 ConfirmStart 会一直保留旧版本备份，强杀/崩溃后
// 可能回滚到旧版本并在 mygo-rolled-back 中跳过该版本。即使服务端缺失或启动
// 失败，App 本身已经正常就绪，也必须完成这次确认；每次启动只调用一次。
func runWhenReady(startServer, confirmStart func()) {
	startServer()
	confirmStart()
}

func stopActiveLauncher() {
	if l := activeLauncher.Load(); l != nil {
		l.stopServer()
	}
}

func startTrayAndServer() {
	l := newLauncher(runtime.GOOS, mygo.App.Version())
	l.resourcesDirFn = func() (string, error) { return mygo.App.Path(mygo.PathResources) }
	l.openExternalFn = mygo.Shell.OpenExternal
	l.openPathFn = mygo.Shell.OpenPath
	l.copyTextFn = mygo.Clipboard.WriteText
	l.checkUpdatesFn = updater.CheckForUpdates
	l.quitFn = mygo.App.Quit
	activeLauncher.Store(l)

	initialState := l.currentMenuState()
	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID:             "better-herdr",
		Icon:           trayIcon,
		IconIsTemplate: false,
		ToolTip:        tooltipText(l.goos, l.version, phaseStarting, ""),
		Menu:           buildMenu(l.goos, initialState, l.menuActions()),
	})
	if err != nil {
		log.Printf("better-herdr: create tray: %v", err)
	} else {
		l.updateMenuFn = func(state menuState) {
			tray.SetMenu(buildMenu(l.goos, state, l.menuActions()))
		}
		l.updateToolTipFn = tray.SetToolTip
		l.notify()
	}

	go l.startServer()
}

func buildMenu(goos string, state menuState, actions menuActions) *mygo.Menu {
	specs := menuSpec(goos, state)
	items := make([]*mygo.MenuItem, 0, len(specs))
	for _, spec := range specs {
		if spec.Separator {
			items = append(items, mygo.Separator())
			continue
		}
		item := &mygo.MenuItem{
			ID:          spec.ID,
			Label:       spec.Label,
			Accelerator: spec.Accelerator,
			Disabled:    spec.Disabled,
		}
		var click func()
		switch spec.Action {
		case actionOpenWorkbench:
			click = actions.openWorkbench
		case actionCopyAddress:
			click = actions.copyAddress
		case actionOpenDataDir:
			click = actions.openDataDir
		case actionCheckUpdates:
			click = actions.checkUpdates
		case actionQuit:
			click = actions.quit
		}
		if click != nil {
			fn := click
			item.Click = func(*mygo.MenuItem, *mygo.Window) { fn() }
		}
		items = append(items, item)
	}
	return mygo.NewMenu(items)
}
