package main

import (
	"strings"
	"testing"
)

func TestResolvePaths(t *testing.T) {
	env := func(values map[string]string) func(string) string {
		return func(key string) string { return values[key] }
	}
	tests := []struct {
		name       string
		dataFlag   string
		assetsFlag string
		environ    map[string]string
		wantData   string
		wantAssets string
		wantError  bool
	}{
		{
			name:       "flags win over environment",
			dataFlag:   "/flag/data",
			assetsFlag: "/flag/assets",
			environ:    map[string]string{dataDirEnv: "/env/data", assetsDirEnv: "/env/assets"},
			wantData:   "/flag/data",
			wantAssets: "/flag/assets",
		},
		{
			name:       "environment used when flags absent",
			environ:    map[string]string{dataDirEnv: "/env/data", assetsDirEnv: "/env/assets"},
			wantData:   "/env/data",
			wantAssets: "/env/assets",
		},
		{
			name:       "each path resolves independently",
			dataFlag:   "/flag/data",
			environ:    map[string]string{assetsDirEnv: "/env/assets"},
			wantData:   "/flag/data",
			wantAssets: "/env/assets",
		},
		{
			name:      "missing data fails closed",
			environ:   map[string]string{assetsDirEnv: "/env/assets"},
			wantError: true,
		},
		{
			name:      "missing assets fails closed",
			environ:   map[string]string{dataDirEnv: "/env/data"},
			wantError: true,
		},
		{
			name:      "nothing supplied fails closed",
			wantError: true,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			data, assets, err := resolvePaths(test.dataFlag, test.assetsFlag, env(test.environ))
			if test.wantError {
				if err == nil {
					t.Fatalf("resolvePaths(%q, %q) = %q, %q, nil; want error", test.dataFlag, test.assetsFlag, data, assets)
				}
				if !strings.Contains(err.Error(), dataDirEnv) || !strings.Contains(err.Error(), assetsDirEnv) {
					t.Fatalf("error %q must name both environment variables", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if data != test.wantData || assets != test.wantAssets {
				t.Fatalf("resolvePaths = %q, %q; want %q, %q", data, assets, test.wantData, test.wantAssets)
			}
		})
	}
}
