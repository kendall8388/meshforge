#pragma once
#include <algorithm>
namespace pss {
template <typename It, typename C> void parallel_stable_sort(It a, It b, C c) { std::stable_sort(a, b, c); }
}
