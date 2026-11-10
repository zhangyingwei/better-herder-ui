import { useRef, useState } from 'react';
import {
  AlertDialog,
  Button,
  Field,
  FullscreenPage,
  ICON_NAMES,
  Icon,
  IconButton,
  ListRow,
  Overlay,
  Popover,
  SegmentedControl,
  Sheet,
  StateView,
  Switch,
} from './index';
import './gallery.css';

export function UiGallery() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);
  const [alertOpen, setAlertOpen] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const [nestedDialog, setNestedDialog] = useState(false);
  const [nestedPopover, setNestedPopover] = useState(false);
  const [nestedAlert, setNestedAlert] = useState(false);
  const [nestedAnchor, setNestedAnchor] = useState<HTMLElement | null>(null);

  // One setState opens all three layers at once; the popover and alert are
  // rendered inside the dialog's React tree to exercise same-commit nesting.
  const [sameFrame, setSameFrame] = useState({ dialog: false, popover: false, alert: false });
  const [sameFrameAnchor, setSameFrameAnchor] = useState<HTMLElement | null>(null);
  const [emptyOpen, setEmptyOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Two sibling layers whose bottom props change while both are open. A
  // re-registration must not move the bottom layer above the top one.
  const [lifetime, setLifetime] = useState({ bottom: false, top: false });
  const [bottomDismissible, setBottomDismissible] = useState(true);
  const [blockedOpen, setBlockedOpen] = useState(false);

  const [fallback, setFallback] = useState('normal');
  const [level, setLevel] = useState('medium');
  const [wake, setWake] = useState(false);
  const [notify, setNotify] = useState(true);

  const popoverAnchorRef = useRef<HTMLSpanElement>(null);
  const nestedAnchorRef = useRef<HTMLSpanElement>(null);
  const sameFrameAnchorRef = useRef<HTMLSpanElement>(null);

  return (
    <main className="gallery">
      <h1>UI primitives</h1>
      <p>阶段 2 原语画廊。仅用于本地行为与双端检查，不进入生产构建。</p>

      <section className="gallery-section">
        <h2>Icon</h2>
        <div className="gallery-icons">
          {ICON_NAMES.map(name => (
            <span className="gallery-icon" key={name}>
              <Icon name={name} size={18} />
              <span>{name}</span>
            </span>
          ))}
        </div>
      </section>

      <section className="gallery-section">
        <h2>Button / IconButton</h2>
        <div className="gallery-row">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="plain">Plain</Button>
          <Button size="sm">Small</Button>
          <Button loading>Loading</Button>
          <IconButton icon="close" label="关闭示例" />
          <IconButton icon="panel" label="切换面板" active />
        </div>
      </section>

      <section className="gallery-section">
        <h2>Switch / SegmentedControl</h2>
        <div className="gallery-row" style={{ alignItems: 'stretch', flexDirection: 'column', maxWidth: 520 }}>
          <Switch checked={wake} onCheckedChange={setWake} label="保持屏幕常亮" description="只在工作台可见时生效" />
          <Switch checked={notify} onCheckedChange={setNotify} label="允许通知" size="lg" />
          <SegmentedControl
            value={fallback}
            onChange={setFallback}
            label="字号"
            options={[
              { value: 'small', label: '小' },
              { value: 'normal', label: '标准' },
              { value: 'large', label: '大' },
            ]}
          />
          <SegmentedControl
            value={level}
            onChange={setLevel}
            label="思考强度"
            size="sm"
            options={[
              { value: 'low', label: 'low' },
              { value: 'medium', label: 'medium' },
              { value: 'high', label: 'high' },
            ]}
          />
        </div>
      </section>

      <section className="gallery-section">
        <h2>ListRow / Field / StateView</h2>
        <div style={{ display: 'grid', gap: 10, maxWidth: 520 }}>
          <ListRow title="权限模式" detail="完整权限，危险操作会询问" leading={<Icon name="lock" />} trailing={<Icon name="chevron" />} role="radio" aria-checked selected />
          <ListRow title="文件" detail="~/Developer/better-herder-ui" leading={<Icon name="folder" />} size="sm" />
          <Field label="分支" optional="可修改" hint="已根据当前工作区建议一个名字">
            <input defaultValue="feat/design-system" />
          </Field>
          <StateView kind="empty" title="还没有项目" detail="接入一个项目开始" action={<Button size="sm">接入项目</Button>} />
          <StateView kind="loading" variant="inline" compact title="正在加载…" />
        </div>
      </section>

      <section className="gallery-section">
        <h2>Overlay 家族</h2>
        <div className="gallery-row">
          <Button data-open="dialog" onClick={() => setDialogOpen(true)}>Dialog</Button>
          <Button data-open="sheet" onClick={() => setSheetOpen(true)}>Sheet</Button>
          <Button data-open="fullscreen" onClick={() => setFullOpen(true)}>Fullscreen</Button>
          <Button data-open="alert" onClick={() => setAlertOpen(true)}>Alert</Button>
          <span className="gallery-anchor" ref={popoverAnchorRef}>
            <Button
              data-open="popover"
              onClick={() => { setAnchor(popoverAnchorRef.current); setPopoverOpen(true); }}
            >Popover</Button>
          </span>
          <Button data-open="nested" onClick={() => setNestedDialog(true)}>Nested</Button>
          <span className="gallery-anchor" ref={sameFrameAnchorRef}>
            <Button
              data-open="nested-same-frame"
              onClick={() => {
                setSameFrameAnchor(sameFrameAnchorRef.current);
                setSameFrame({ dialog: true, popover: true, alert: true });
              }}
            >同帧三层</Button>
          </span>
          <Button data-open="empty" onClick={() => setEmptyOpen(true)}>Empty</Button>
          <Button data-open="fullscreen-settings" onClick={() => setSettingsOpen(true)}>Settings fullscreen</Button>
          <Button
            data-open="lifetime-order"
            onClick={() => {
              setBottomDismissible(true);
              setLifetime({ bottom: true, top: true });
            }}
          >属性切换</Button>
          <Button data-open="blocked" onClick={() => setBlockedOpen(true)}>阻断层</Button>
        </div>
      </section>

      <Overlay
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Dialog 示例"
        data-testid="gallery-dialog-surface"
        footer={<Button onClick={() => setDialogOpen(false)}>保存</Button>}
      >
        <p>桌面居中卡片，手机底部 sheet。Esc、遮罩点击与系统返回都只关闭这一层。</p>
        <Field label="名称" hint="焦点会先落在输入框">
          <input defaultValue="设计系统" />
        </Field>
      </Overlay>

      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Sheet 示例"
        footer={<Button block onClick={() => setSheetOpen(false)}>完成</Button>}
      >
        <p>底部 sheet，手机可下拉关闭。</p>
      </Sheet>

      <FullscreenPage open={fullOpen} onClose={() => setFullOpen(false)} title="全屏页示例">
        <p>桌面是宽卡片，手机是全屏页。</p>
      </FullscreenPage>

      <AlertDialog
        open={alertOpen}
        title="关闭工作区？"
        message="未发送的草稿会保留。"
        actions={[
          { label: '取消', tone: 'cancel', onSelect: () => setAlertOpen(false) },
          { label: '关闭', tone: 'destructive', onSelect: () => setAlertOpen(false) },
        ]}
        onClose={() => setAlertOpen(false)}
      />

      <Popover
        open={popoverOpen}
        onClose={() => setPopoverOpen(false)}
        title="模型选择"
        anchor={anchor}
        align="end"
      >
        <p>桌面锚定在触发按钮旁；手机解析为底部 sheet。</p>
        <Button size="sm">完成</Button>
      </Popover>

      <Overlay open={nestedDialog} onClose={() => setNestedDialog(false)} title="嵌套测试">
        <p>先打开 Popover，再打开 Alert，验证 Esc 只关栈顶。</p>
        <div className="gallery-row">
          <span className="gallery-anchor" ref={nestedAnchorRef}>
            <Button
              data-open="nested-popover"
              onClick={() => { setNestedAnchor(nestedAnchorRef.current); setNestedPopover(true); }}
            >打开 Popover</Button>
          </span>
          <Button data-open="nested-alert" onClick={() => setNestedAlert(true)}>打开 Alert</Button>
        </div>
      </Overlay>

      <Popover
        open={nestedPopover}
        onClose={() => setNestedPopover(false)}
        title="嵌套 Popover"
        anchor={nestedAnchor}
        align="start"
      >
        <p>这是第二层。</p>
        <Button size="sm" data-open="nested-alert" onClick={() => setNestedAlert(true)}>再开 Alert</Button>
        <Button size="sm" data-open="nested-blocked" onClick={() => setBlockedOpen(true)}>打开阻断层</Button>
      </Popover>

      <AlertDialog
        open={nestedAlert}
        title="第三层 Alert"
        message="按 Esc 应只关闭这一层。"
        actions={[
          { label: '取消', tone: 'cancel', onSelect: () => setNestedAlert(false) },
          { label: '确定', tone: 'destructive', onSelect: () => setNestedAlert(false) },
        ]}
        onClose={() => setNestedAlert(false)}
      />

      <Overlay
        open={sameFrame.dialog}
        onClose={() => setSameFrame(previous => ({ ...previous, dialog: false }))}
        title="同帧第一层"
      >
        <p>一次 setState 同时打开 dialog → popover → alert；子层的 layout effect 先跑。</p>
        <Popover
          open={sameFrame.popover}
          onClose={() => setSameFrame(previous => ({ ...previous, popover: false }))}
          title="同帧第二层"
          anchor={sameFrameAnchor}
          align="start"
        >
          <p>第二层。</p>
          <AlertDialog
            open={sameFrame.alert}
            title="同帧第三层"
            message="按 Esc 应依次关闭 alert → popover → dialog。"
            actions={[
              { label: '取消', tone: 'cancel', onSelect: () => setSameFrame(previous => ({ ...previous, alert: false })) },
              { label: '确定', tone: 'destructive', onSelect: () => setSameFrame(previous => ({ ...previous, alert: false })) },
            ]}
            onClose={() => setSameFrame(previous => ({ ...previous, alert: false }))}
          />
        </Popover>
      </Overlay>

      <Overlay
        open={emptyOpen}
        onClose={() => setEmptyOpen(false)}
        title="空焦点陷阱"
        header={false}
      >
        <p>这个对话框没有可聚焦元素：Tab 必须留在容器上，不能跑到背景。</p>
      </Overlay>

      <FullscreenPage
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="设置全屏页"
        size="settings"
      >
        <p>桌面是 880×660 的设置卡片；手机必须铺满视口。</p>
      </FullscreenPage>

      <Overlay
        open={lifetime.bottom}
        onClose={() => setLifetime(previous => ({ ...previous, bottom: false }))}
        title="生命周期-底层"
        dismissible={bottomDismissible}
      >
        <p>底层。顶层打开后它的 dismissible 会被切换，栈位置必须不变。</p>
      </Overlay>

      <Overlay
        open={lifetime.top}
        onClose={() => setLifetime(previous => ({ ...previous, top: false }))}
        title="生命周期-顶层"
      >
        <p>顶层。</p>
        <Button data-toggle-bottom onClick={() => setBottomDismissible(false)}>切换底层 dismissible</Button>
      </Overlay>

      <Overlay
        open={blockedOpen}
        onClose={() => setBlockedOpen(false)}
        title="阻断层"
        dismissible={false}
        closeOnBack={false}
      >
        <p>dismissible=false：Esc、遮罩、返回都不关闭，也不建立 history entry；只能点右上角关闭。</p>
        <Button data-close="blocked" onClick={() => setBlockedOpen(false)}>显式关闭</Button>
      </Overlay>
    </main>
  );
}
