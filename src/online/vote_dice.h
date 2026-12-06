// The d20 roll-off's state (vote-flow.js rolls, vote-art.js draws): the roll on screen and when it started.
namespace dice {
static Roll roll{};
static uint64_t started;
constexpr uint64_t length_ms=2170;
static const bool test=getenv("DRTC_TEST_DICE")!=nullptr;
static void start(const Roll &r){roll=r;started=GetTickCount64();}
static void clear(){roll={};}
static bool rolling(uint32_t id){return roll.id&&roll.id==id&&GetTickCount64()-started<length_ms;}
}
