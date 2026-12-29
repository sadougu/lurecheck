#!/usr/bin/env node
import {
  main
} from "./chunk-6K6VKH6J.mjs";
import "./chunk-W7WE5QE7.mjs";
import "./chunk-2VWMF3U4.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
