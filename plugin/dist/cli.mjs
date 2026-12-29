#!/usr/bin/env node
import {
  main
} from "./chunk-FMKECRP5.mjs";
import "./chunk-WKZ7FXXI.mjs";
import "./chunk-RU6BXYTJ.mjs";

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
