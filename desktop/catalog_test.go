package main

import (
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

func testPackage(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "main"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "main", "app-config.json"), []byte(`{"app":{"pages":["pages/index"]}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "main", "logic.js"), []byte("App({})"), 0600); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestPackageViewportMode(t *testing.T) {
	for _, tc := range []struct {
		name, config, entry string
		fixed               bool
	}{
		{"default", `{"app":{"pages":["index"]}}`, "index", true},
		{"false", `{"app":{"entryPagePath":"index","resizable":false}}`, "index", true},
		{"string", `{"app":{"entryPagePath":"index","resizable":"true"}}`, "index", true},
		{"resizable", `{"app":{"entryPagePath":"index","resizable": true }}`, "index", false},
		{"game", `{"app":{"runtimeType":"game"}}`, "game", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pkg, err := readPackage(fstest.MapFS{
				"main/app-config.json": {Data: []byte(tc.config)},
				"main/logic.js":        {Data: []byte("App({})")},
			})
			if err != nil {
				t.Fatal(err)
			}
			if pkg.entry != tc.entry || pkg.fixedViewport != tc.fixed {
				t.Fatalf("package = %+v, want entry %s with fixed viewport %v", pkg, tc.entry, tc.fixed)
			}
		})
	}
}

func TestAppWindowSizeDefaults(t *testing.T) {
	for _, tc := range []struct {
		fixed      bool
		size, want appWindowSize
	}{
		{true, appWindowSize{}, appWindowSize{414, 736}},
		{false, appWindowSize{}, appWindowSize{460, 780}},
		{true, appWindowSize{Width: 560}, appWindowSize{560, 736}},
		{false, appWindowSize{Height: 550}, appWindowSize{460, 550}},
		{true, appWindowSize{320, 380}, appWindowSize{320, 380}},
	} {
		if got := tc.size.withDefaults(tc.fixed); got != tc.want {
			t.Errorf("size %+v with fixed viewport %v = %+v, want %+v", tc.size, tc.fixed, got, tc.want)
		}
	}
}

func TestImportRejectsSymlinksAndKeepsExistingPackage(t *testing.T) {
	source := testPackage(t)
	dest := t.TempDir()
	if err := os.Symlink(filepath.Join(source, "main", "logic.js"), filepath.Join(source, "linked")); err != nil {
		t.Skip(err)
	}
	if _, err := importPackage(source, dest); err == nil {
		t.Fatal("import followed a symbolic link")
	}
	if err := os.Remove(filepath.Join(source, "linked")); err != nil {
		t.Fatal(err)
	}
	app, err := importPackage(source, dest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := importPackage(source, dest); err == nil {
		t.Fatal("silently replaced an existing package")
	}
	if _, err := os.Stat(filepath.Join(dest, "packages", app.AppID, "main", "logic.js")); err != nil {
		t.Fatal(err)
	}
}
