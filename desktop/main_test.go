package main

import (
	"reflect"
	"testing"
)

func TestRunWhenReadyStartsServerThenConfirmsUpdate(t *testing.T) {
	var calls []string
	runWhenReady(
		func() { calls = append(calls, "server") },
		func() { calls = append(calls, "confirm") },
	)
	want := []string{"server", "confirm"}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("runWhenReady() call order = %q, want %q", calls, want)
	}
}
