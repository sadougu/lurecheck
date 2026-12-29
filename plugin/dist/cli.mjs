#!/usr/bin/env node
import {
  main
} from "./chunk-5YFB3AFK.mjs";
import "./chunk-Z6RGQWCO.mjs";
import "./chunk-QT64UURL.mjs";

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
