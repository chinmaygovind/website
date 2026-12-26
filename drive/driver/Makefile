# -ffp-contract=off is load bearing: a fused multiply-add rounds once where the
# game's JavaScript rounds twice, and the search would be driving another car.
CXX ?= g++
FLAGS = -std=c++17 -O3 -march=native -ffp-contract=off -fno-math-errno -Wall -pthread
BIN ?= build
all: $(BIN)/driver $(BIN)/beam $(BIN)/parity
$(BIN)/%: %.cpp $(wildcard *.hpp)
	@mkdir -p $(BIN)
	$(CXX) $(FLAGS) -o $@ $<
