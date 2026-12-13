# SmartCalc X

Advanced Scientific & Mathematical Calculator powered by a native **C++17 AST calculation engine** (with Flex/GNU Bison grammar specifications in `backend/parser/`), **SQLite** persistence, an **Express `/api/v1` API**, and a responsive multi-page **React + Tailwind CSS** web interface with Dark and Light themes.

## Architecture

- **C++17 Core Engine (`backend/cpp/`)**: Lexer, precedence-driven AST parser (`std::unique_ptr`), semantic validator, post-order step-by-step trace evaluator, graph sampler, equation solver (linear, quadratic, degree ≤ 4 polynomial, 2×2 & 3×3 systems), matrix calculator (1×1–10×10), statistics engine, and 64-bit programmer integer unit.
- **Flex & Bison Grammar (`backend/parser/lexer.l`, `backend/parser/parser.y`, `backend/CMakeLists.txt`)**: Reference C++ scanner and Bison parser grammar definitions matching the C++17 engine's token and precedence rules.
- **Persistence (`backend/api/db.ts`)**: Embedded SQLite via `node:sqlite` (`data/smartcalc.db`) with parameterized queries, transactions, and versioned migrations for history, favorites, settings, analytics events, and verified formulas.
- **Web Interface (`src/`)**: 14-page responsive glassmorphism workspace (Dashboard, Standard Calculator, Scientific Calculator with Hybrid Hexagonal + Conventional Keypad, Graph Plotter, Equation Solver, Matrix Calculator, Statistics Calculator, Programmer Calculator, Unit Converter, Formula Library, interactive C++ Compiler Lab, History & Archive, Analytics, and Settings) with KaTeX formula rendering and interactive HTML5 Canvas graphing.

## Running Locally on Your PC (Windows / macOS / Linux)

### Prerequisites
- **Node.js v22.5+** (includes built-in `node:sqlite`; check with `node -v`)
- **C++17 compiler (`g++`)**:
  - **Windows 10/11**: Install [WinLibs / MSYS2 MinGW-w64](https://www.msys2.org/) and ensure `g++` is in your system `PATH`
  - **macOS**: Run `xcode-select --install`
  - **Linux (Ubuntu/Debian)**: Run `sudo apt install build-essential`

### Quick Start
1. Extract `SmartCalc-X.zip` and open a terminal inside the `SmartCalc-X` folder.
2. Install Node.js dependencies:
   ```bash
   npm install
   ```
3. Start the full-stack server (automatically compiles `backend/cpp` on first run):
   ```bash
   npm run dev
   ```
4. Open **http://localhost:3000** in your browser.

### Optional Production Build & C++ Acceptance Tests
```bash
# Run C++17 unit/acceptance test suite
mkdir -p backend/build
g++ -std=c++17 -O2 -Wall -Wextra -Ibackend/cpp backend/cpp/lexer.cpp backend/cpp/parser.cpp backend/cpp/evaluator.cpp backend/cpp/modules.cpp backend/tests/test_engine.cpp -o backend/build/test_engine
./backend/build/test_engine

# Production build & start
npm run build
npm start
```
