// Single-threaded stand-in for the parts of Intel TBB that Instant Meshes uses (WebAssembly build).
#pragma once
#include <algorithm>
#include <vector>
#include <queue>
#include <cstddef>
#include <type_traits>
namespace tbb {
template <typename T> struct blocked_range {
  T b, e; size_t g;
  blocked_range(T b_, T e_, size_t g_ = 1) : b(b_), e(e_), g(g_) {}
  T begin() const { return b; }
  T end() const { return e; }
  size_t size() const { return (size_t)(e - b); }
  size_t grainsize() const { return g; }
  bool empty() const { return !(b < e); }
};
template <typename R, typename F, typename std::enable_if<!std::is_integral<R>::value, int>::type = 0>
void parallel_for(const R &r, const F &f) { f(r); }
template <typename I, typename F, typename std::enable_if<std::is_integral<I>::value, int>::type = 0>
void parallel_for(I a, I b, const F &f) { for (I i = a; i < b; ++i) f(i); }
template <typename R, typename V, typename F, typename Red>
V parallel_reduce(const R &r, const V &identity, const F &f, const Red &) { return f(r, identity); }
template <typename R, typename V, typename F, typename Red>
V parallel_deterministic_reduce(const R &r, const V &identity, const F &f, const Red &) { return f(r, identity); }
template <typename It> void parallel_sort(It a, It b) { std::sort(a, b); }
template <typename It, typename C> void parallel_sort(It a, It b, const C &c) { std::sort(a, b, c); }
struct spin_mutex {
  struct scoped_lock {
    scoped_lock() {}
    explicit scoped_lock(spin_mutex &) {}
    void acquire(spin_mutex &) {}
    void release() {}
  };
  void lock() {}
  void unlock() {}
};
template <typename T> struct concurrent_vector : std::vector<T> {};
template <typename T, typename C = std::less<T>> struct concurrent_priority_queue {
  std::priority_queue<T, std::vector<T>, C> q;
  void push(const T &x) { q.push(x); }
  bool try_pop(T &x) { if (q.empty()) return false; x = q.top(); q.pop(); return true; }
  bool empty() const { return q.empty(); }
  size_t size() const { return q.size(); }
};
struct task_scheduler_init { static const int automatic = -1; task_scheduler_init(int = automatic) {} };
// the BVH builder derives from tbb::task; the WebAssembly build only calls its serial path
struct task {
  virtual ~task() {}
  virtual task *execute() = 0;
  void *allocate_continuation() { return nullptr; }
  void *allocate_child() { return nullptr; }
  static void *allocate_root() { return nullptr; }
  static void spawn_root_and_wait(task &) {}
  void spawn(task &) {}
  void recycle_as_child_of(task &) {}
  void set_ref_count(int) {}
};
struct empty_task : task { task *execute() { return nullptr; } };
}
