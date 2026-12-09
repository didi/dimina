package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

type sdkWindow struct {
	ID    string `json:"id"`
	AppID string `json:"appId"`
	Name  string `json:"name"`
	Ready bool   `json:"ready"`
}

// Keep dimensions within the range of native coordinates after DPI scaling.
const maxSDKWindowDimension = 32767

type sdkOpenOptions struct {
	AppID  string `json:"appId"`
	Path   string `json:"path"`
	Name   string `json:"name"`
	Width  *int32 `json:"width"`
	Height *int32 `json:"height"`
}
type sdkWindowHost interface {
	sdkOpen(context.Context, sdkOpenOptions) (sdkWindow, error)
	sdkWindows() []sdkWindow
	sdkFocus(string) error
	sdkClose(string) error
	sdkImport(string) (miniProgram, error)
}
type sdkControl struct {
	host        sdkWindowHost
	token       string
	native      *nativeBridge
	diagnostics *desktopDiagnostics
}

func newSDKControl(host sdkWindowHost) *sdkControl {
	diagnostics := &desktopDiagnostics{}
	if desktop, ok := host.(*Desktop); ok {
		diagnostics = &desktop.diagnostics
	}
	return &sdkControl{host: host, token: secret(), native: newNativeBridge(os.Stdout), diagnostics: diagnostics}
}

func (s *sdkControl) serve(w http.ResponseWriter, r *http.Request, method string) {
	w.Header().Set("Cache-Control", "no-store")
	expected := "Bearer " + s.token
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(expected)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if method == "windows" && r.Method == http.MethodGet {
		writeResult(w, s.host.sdkWindows(), nil)
		return
	}
	if method == "diagnostics" && r.Method == http.MethodGet {
		writeResult(w, s.diagnostics.json(), nil)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "POST required", http.StatusMethodNotAllowed)
		return
	}
	decode := func(value any) error {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		decoder.DisallowUnknownFields()
		return decoder.Decode(value)
	}
	var value any
	var err error
	switch method {
	case "diagnostics":
		var options diagnosticsOptions
		if err = decode(&options); err == nil {
			v := options.Versions
			if max(len(v.Host), len(v.SDK), len(v.JSSDK), len(v.Compiler)) > 128 {
				err = errors.New("diagnostic version values must be at most 128 bytes")
			} else {
				s.diagnostics.configure(options)
			}
		}
	case "registerApi":
		var options nativeRegistration
		if err = decode(&options); err == nil {
			err = s.native.register(options)
			if err == nil {
				if host, ok := s.host.(*Desktop); ok {
					host.publishNativeAPIs()
				}
			}
		}
	case "open":
		var options sdkOpenOptions
		if err = decode(&options); err == nil {
			switch {
			case !appIDPattern.MatchString(options.AppID):
				err = errors.New("invalid appId")
			case options.Width != nil && (*options.Width < 1 || *options.Width > maxSDKWindowDimension):
				err = fmt.Errorf("width must be an integer from 1 to %d", maxSDKWindowDimension)
			case options.Height != nil && (*options.Height < 1 || *options.Height > maxSDKWindowDimension):
				err = fmt.Errorf("height must be an integer from 1 to %d", maxSDKWindowDimension)
			default:
				ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
				defer cancel()
				value, err = s.host.sdkOpen(ctx, options)
			}
		}
	case "focus", "close":
		var args struct {
			ID string `json:"id"`
		}
		if err = decode(&args); err == nil {
			if args.ID == "" {
				err = errors.New("window id is required")
			} else if method == "focus" {
				err = s.host.sdkFocus(args.ID)
			} else {
				err = s.host.sdkClose(args.ID)
			}
		}
	case "closeAll":
		for _, window := range s.host.sdkWindows() {
			if e := s.host.sdkClose(window.ID); e != nil {
				err = e
				break
			}
		}
	case "import":
		var args struct {
			Path string `json:"path"`
		}
		if err = decode(&args); err == nil {
			if !filepath.IsAbs(args.Path) {
				err = errors.New("package path must be absolute")
			} else {
				value, err = s.host.sdkImport(args.Path)
			}
		}
	default:
		http.NotFound(w, r)
		return
	}
	writeResult(w, value, err)
}

var nativeAPIsChanged = mygo.NewEvent[[]string]("desktop:native-apis")

func (d *Desktop) publishNativeAPIs() {
	d.mu.Lock()
	windows := make([]*appWindow, 0, len(d.windows))
	for _, state := range d.windows {
		windows = append(windows, state)
	}
	d.mu.Unlock()
	mygo.RunOnMain(func() {
		for _, state := range windows {
			if !state.closing {
				_ = nativeAPIsChanged.Emit(state.window, d.resources.sdk.native.names(state.app.AppID))
			}
		}
	})
}

func (d *Desktop) InvokeHostApi(ctx context.Context, name string, params json.RawMessage) (result json.RawMessage, callErr error) {
	state, ok := d.caller(ctx)
	if !ok || state == nil || d.resources.sdk == nil {
		return nil, errors.New("native SDK host is unavailable")
	}
	event := windowDiagnostic(state, "")
	event.API = name
	if finish := d.diagnostics.beginAPI(event); finish != nil {
		defer func() {
			var reply struct {
				ErrMsg string `json:"errMsg"`
			}
			_ = json.Unmarshal(result, &reply)
			finish(callErr, reply.ErrMsg != "" && !strings.HasSuffix(reply.ErrMsg, ":ok"))
		}()
	}
	if len(params) == 0 {
		params = json.RawMessage(`{}`)
	}
	return d.resources.sdk.native.invoke(ctx, state, name, params)
}

func describeSDKWindow(state *appWindow) sdkWindow {
	info := sdkWindow{ID: state.id, AppID: state.app.AppID, Name: state.app.Name}
	select {
	case <-state.ready:
		info.Ready = state.readyErr == nil
	default:
	}
	return info
}
func (d *Desktop) sdkWindows() []sdkWindow {
	d.mu.Lock()
	defer d.mu.Unlock()
	windows := make([]sdkWindow, 0, len(d.windows))
	for _, state := range d.windows {
		windows = append(windows, describeSDKWindow(state))
	}
	return windows
}
func (d *Desktop) sdkFind(id string) *appWindow {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, state := range d.windows {
		if state.id == id {
			return state
		}
	}
	return nil
}
func (d *Desktop) sdkFocus(id string) error {
	state := d.sdkFind(id)
	if state == nil {
		return errors.New("window is closed")
	}
	mygo.RunOnMain(func() {
		if state.presented && !state.closing {
			state.window.Show()
			state.window.Focus()
		}
	})
	return nil
}
func (d *Desktop) sdkClose(id string) error {
	state := d.sdkFind(id)
	if state == nil {
		return nil
	}
	mygo.RunOnMain(func() {
		if state.closing {
			return
		}
		// Mark the close transaction before asking the renderer to dismiss.
		// Concurrent open requests must not reuse this window during that roundtrip.
		state.beginClosing()
		if state.presented && closeRequested.Emit(state.window, true) == nil {
			return
		}
		state.window.Hide()
		state.window.Close()
	})
	select {
	case <-state.closed:
		return nil
	case <-time.After(10 * time.Second):
		// A stalled renderer cannot prevent the host from disposing its window.
		mygo.RunOnMain(func() { state.window.Hide(); state.window.Close() })
		select {
		case <-state.closed:
			return nil
		case <-time.After(5 * time.Second):
			return errors.New("window did not close")
		}
	}
}
func (d *Desktop) sdkImport(path string) (miniProgram, error) {
	return importPackage(path, d.resources.dataDir)
}
func (d *Desktop) sdkOpen(ctx context.Context, options sdkOpenOptions) (sdkWindow, error) {
	var empty sdkWindow
	if !appIDPattern.MatchString(options.AppID) {
		return empty, errors.New("invalid appId")
	}
	capture := d.diagnostics.generation.Load()
	event := diagnosticEvent{Phase: "open-requested", AppID: options.AppID, PagePath: options.Path}
	d.diagnostics.record(capture, event)
	fail := func(reason string) {
		event.Phase, event.Failure = "launch-failed", reason
		d.diagnostics.record(capture, event)
	}
	// Imported packages override configured packages, which override bundled demos.
	var source fs.FS
	for _, root := range []string{filepath.Join(d.resources.dataDir, "packages"), d.resources.packageRoot} {
		if root == "" {
			continue
		}
		dir := filepath.Join(root, options.AppID)
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			source = os.DirFS(dir)
			break
		}
	}
	if source == nil {
		var err error
		source, err = fs.Sub(d.resources.assets, options.AppID)
		if err != nil {
			fail("app-package")
			return empty, err
		}
	}
	pkg, err := readPackage(source)
	if err != nil {
		fail("app-package")
		return empty, err
	}
	if options.Path == "" {
		options.Path = pkg.entry
	}
	if strings.TrimSpace(options.Name) == "" {
		options.Name = options.AppID
	}
	size := appWindowSize{}
	if options.Width != nil {
		size.Width = int(*options.Width)
	}
	if options.Height != nil {
		size.Height = int(*options.Height)
	}
	state, err := d.openProgram(ctx, miniProgram{
		AppID: options.AppID, Path: options.Path, Name: options.Name, fixedViewport: pkg.fixedViewport,
	}, size)
	if err != nil {
		fail("window-create")
		return empty, err
	}
	event.WindowID, event.PagePath = state.id, state.app.Path
	select {
	case <-state.ready:
		if state.readyErr != nil {
			fail("runtime-startup")
			return describeSDKWindow(state), state.readyErr
		}
		return describeSDKWindow(state), nil
	case <-ctx.Done():
		fail("window-wait")
		return describeSDKWindow(state), ctx.Err()
	}
}
